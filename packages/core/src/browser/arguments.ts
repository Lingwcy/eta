import type { BrowserCondition } from "@eta/browser-use/protocol";
import { BrowserError } from "@eta/browser-use/protocol";

type Fields = Record<string, unknown>;

/** Names models use for the same thing, taken from common browser tools. */
const ALIASES: Record<string, string> = {
  tabID: "tabId",
  tab: "tabId",
  frameID: "frameId",
  path: "file",
  filePath: "file",
  paths: "files",
  value: "text",
  promptText: "text",
  expression: "script",
  code: "script",
  key: "keys",
  checked: "state",
  accept: "state",
  timeout: "timeoutMs",
  delayMs: "ms",
  delay: "ms",
  time: "ms",
  duration: "ms",
  options: "values",
  fileID: "id",
  requestId: "id",
  ignoreCache: "fresh",
};

const object = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const refOf = (value: unknown) =>
  typeof value === "string" ? value.trim().replace(/^\[?(?:ref=)?(e\d+)\]?$/, "$1") : value;
const list = (value: unknown) => (typeof value === "string" ? [value] : value);

/**
 * Rewrites unambiguous variants of the documented parameters before they are validated. A field
 * that names the same thing twice with different values is left for the validation to refuse.
 */
export function prepareBrowserArguments(input: unknown): Fields {
  if (!object(input)) return input as Fields;
  const { condition, ...given } = input;
  const args: Fields = {};
  // `wait` once took a nested condition, and other tools still do.
  const wanted = object(condition) ? condition : {};
  for (const [name, value] of Object.entries({ ...wanted, ...given })) {
    if (value === null || value === undefined) continue;
    const alias = Object.hasOwn(ALIASES, name) && !Object.hasOwn(given, ALIASES[name]!);
    args[alias ? ALIASES[name]! : name] = value;
  }
  const move = (from: string, to: string) => {
    if (args[from] === undefined || args[to] !== undefined) return;
    args[to] = args[from];
    delete args[from];
  };
  if (args.fullPage !== undefined) {
    if (args.fullPage === true) args.screenshot = "page";
    delete args.fullPage;
  }
  args.ref = refOf(args.ref);
  args.toRef = refOf(args.toRef);
  if (typeof args.keys === "string")
    args.keys = args.keys.length > 1 ? args.keys.split("+").map((key) => key.trim()) : [args.keys];
  if (Array.isArray(args.fields))
    args.fields = args.fields.map((field: unknown) => {
      if (!object(field)) return field;
      const { type: _type, value, checked, values, ...rest } = field;
      return {
        ...rest,
        ref: refOf(field.ref),
        ...(typeof value === "string" ? { text: value } : {}),
        ...(typeof (value ?? checked) === "boolean" ? { state: value ?? checked } : {}),
        ...(values === undefined ? {} : { values: list(values) }),
      };
    });
  switch (args.action) {
    case "open":
      // Pages cannot be opened from the disk itself; the preview shows the same file.
      if (typeof args.url === "string" && /^file:/i.test(args.url)) move("url", "file");
      break;
    case "select":
      if (Array.isArray(args.text)) move("text", "values");
      args.values = list(args.values ?? args.text);
      delete args.text;
      break;
    case "upload":
    case "drop":
      move("file", "files");
      args.files = list(args.files);
      break;
    case "network":
      // With an id the address asks for approval to read that site's answer.
      if (args.id === undefined) move("url", "pattern");
      break;
    case "mock":
      move("url", "pattern");
      if (object(args.body) || Array.isArray(args.body)) args.body = JSON.stringify(args.body);
      break;
    case "wait": {
      move("url", "pattern");
      const { kind } = args;
      delete args.kind;
      if (kind === "url") move("text", "pattern");
      if (kind === "text_gone") args.gone = true;
      if (typeof args.textGone === "string") {
        move("textGone", "text");
        args.gone = true;
      }
      if (args.state === "hidden" || args.state === "detached") args.gone = true;
      delete args.state;
      break;
    }
    default:
  }
  if (typeof args.timeoutMs === "number")
    args.timeoutMs = Math.min(30_000, Math.max(0, Math.round(args.timeoutMs)));
  if (typeof args.ms === "number") args.ms = Math.min(30_000, Math.max(0, Math.round(args.ms)));
  for (const [name, value] of Object.entries(args)) if (value === undefined) delete args[name];
  return args;
}

export interface WaitArguments {
  text?: string;
  selector?: string;
  ref?: string;
  pattern?: string;
  gone?: boolean;
  inFrame?: string;
  ms?: number;
  timeoutMs?: number;
}

/** What `wait` waits for follows from the fields given. */
export function waitCondition(args: WaitArguments): {
  condition: BrowserCondition;
  timeoutMs: number;
} {
  const { text, selector, ref, pattern, gone, inFrame, ms, timeoutMs } = args;
  const place = inFrame === undefined ? {} : { frame: inFrame };
  const absent = gone ? { gone } : {};
  const conditions: BrowserCondition[] = [
    ...(text ? [{ kind: "text" as const, text, ...absent, ...place }] : []),
    ...(selector ? [{ kind: "selector" as const, selector, ...absent, ...place }] : []),
    ...(ref ? [{ kind: "ref" as const, ref, ...absent }] : []),
    ...(pattern ? [{ kind: "url" as const, text: pattern }] : []),
  ];
  if (conditions.length > 1)
    throw new BrowserError("invalid_input", "wait 一次只能等待一个条件，请分开调用");
  const [condition] = conditions;
  if (condition) return { condition, timeoutMs: timeoutMs ?? ms ?? 5000 };
  // A lone time is a pause; waiting for a page that has already loaded would return at once.
  const pause = ms ?? timeoutMs;
  return pause === undefined
    ? { condition: { kind: "loaded" }, timeoutMs: 10_000 }
    : { condition: { kind: "delay" }, timeoutMs: pause };
}
