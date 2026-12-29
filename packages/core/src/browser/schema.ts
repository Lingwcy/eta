import { Type } from "typebox";
import { intentParameter, TOOL_INTENT } from "@eta/agent/tools";

const Point = Type.Object({ x: Type.Number(), y: Type.Number() });
const Applied = Type.Union([Type.Literal("no"), Type.Literal("yes"), Type.Literal("unknown")]);
const Verification = Type.Object({
  status: Type.Union([
    Type.Literal("satisfied"),
    Type.Literal("unsatisfied"),
    Type.Literal("unverified"),
  ]),
  noOp: Type.Optional(Type.Boolean()),
  actual: Type.Optional(Type.String()),
});
const LogEntry = Type.Object({
  source: Type.String(),
  level: Type.String(),
  text: Type.String(),
  url: Type.Optional(Type.String()),
  line: Type.Optional(Type.Number()),
  status: Type.Optional(Type.Number()),
});
const File = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  name: Type.String(),
  state: Type.String(),
  bytes: Type.Number(),
  path: Type.String(),
});
const Request = Type.Object({
  id: Type.String(),
  method: Type.String(),
  url: Type.String(),
  type: Type.String(),
  status: Type.Optional(Type.Number()),
  error: Type.Optional(Type.String()),
  mocked: Type.Optional(Type.Boolean()),
  durationMs: Type.Optional(Type.Number()),
  bytes: Type.Optional(Type.Number()),
});
const Frame = Type.Object({
  id: Type.String(),
  tabId: Type.String(),
  url: Type.String(),
  title: Type.String(),
  loading: Type.Boolean(),
  viewport: Type.Object({ width: Type.Number(), height: Type.Number() }),
  scroll: Type.Object({
    x: Type.Number(),
    y: Type.Number(),
    width: Type.Number(),
    height: Type.Number(),
  }),
});

export const browserResult = Type.Union([
  Type.Object({
    ok: Type.Literal(true),
    frame: Type.Optional(Frame),
    snapshot: Type.Optional(Type.String()),
    update: Type.Optional(Type.Object({ since: Type.String(), text: Type.String() })),
    truncated: Type.Optional(Type.Boolean()),
    image: Type.Optional(
      Type.Object({ type: Type.Literal("image"), data: Type.String(), mimeType: Type.String() }),
    ),
    problems: Type.Optional(Type.Object({ count: Type.Number(), recent: Type.Array(LogEntry) })),
    applied: Type.Optional(Applied),
    verification: Type.Optional(Verification),
    condition: Type.Optional(Type.Union([Type.Literal("satisfied"), Type.Literal("timeout")])),
    dialog: Type.Optional(
      Type.Object({
        type: Type.String(),
        message: Type.String(),
        defaultPrompt: Type.Optional(Type.String()),
      }),
    ),
    tabId: Type.Optional(Type.String()),
    popups: Type.Optional(Type.Array(Type.String())),
    blocked: Type.Optional(Type.String()),
    unreadable: Type.Optional(
      Type.Object({
        code: Type.String(),
        message: Type.String(),
        url: Type.Optional(Type.String()),
      }),
    ),
    tabs: Type.Optional(
      Type.Array(
        Type.Object({
          id: Type.String(),
          url: Type.String(),
          title: Type.String(),
          loading: Type.Boolean(),
          visible: Type.Boolean(),
          current: Type.Boolean(),
        }),
      ),
    ),
    value: Type.Optional(Type.String()),
    valueTruncated: Type.Optional(Type.Boolean()),
    total: Type.Optional(Type.Number()),
    entries: Type.Optional(Type.Array(LogEntry)),
    closed: Type.Optional(Type.String()),
    shown: Type.Optional(Type.String()),
    imageTruncated: Type.Optional(Type.Boolean()),
    fileChooser: Type.Optional(Type.Object({ ref: Type.String(), multiple: Type.Boolean() })),
    downloads: Type.Optional(Type.Array(File)),
    files: Type.Optional(Type.Array(File)),
    recording: Type.Optional(Type.String()),
    requests: Type.Optional(Type.Array(Request)),
    request: Type.Optional(Type.Unknown()),
    routes: Type.Optional(Type.Array(Type.Unknown())),
    emulation: Type.Optional(Type.Unknown()),
    findings: Type.Optional(Type.Array(Type.Unknown())),
    metrics: Type.Optional(Type.Unknown()),
    analysis: Type.Optional(Type.Unknown()),
    notes: Type.Array(Type.String()),
  }),
  Type.Object({
    ok: Type.Literal(false),
    error: Type.Object({ code: Type.String(), message: Type.String() }),
    applied: Applied,
    url: Type.Optional(Type.String()),
    recovery: Type.Optional(Type.String()),
  }),
]);

const text = (description: string, maxLength = 16_000) =>
  Type.Optional(Type.String({ maxLength, description }));
const flag = (description: string) => Type.Optional(Type.Boolean({ description }));
const strings = (description: string, maxItems: number) =>
  Type.Optional(
    Type.Array(Type.String({ maxLength: 4000 }), { minItems: 1, maxItems, description }),
  );

export const browserActions = [
  "open",
  "navigate",
  "back",
  "forward",
  "reload",
  "stop",
  "tabs",
  "show",
  "close",
  "observe",
  "click",
  "hover",
  "drag",
  "fill",
  "fill_form",
  "type",
  "press",
  "select",
  "check",
  "scroll",
  "upload",
  "drop",
  "dialog",
  "wait",
  "evaluate",
  "logs",
  "network",
  "mock",
  "emulate",
  "audit",
  "record",
  "files",
  "analyze",
] as const;

export const browserParameters = Type.Object(
  {
    description: intentParameter,
    action: Type.Union(browserActions.map((action) => Type.Literal(action))),
    url: text(
      "open/navigate: the address. observe, and network with id: only to ask for approval to read that public site.",
      8000,
    ),
    file: text(
      "open: an HTML file or directory in the workspace, e.g. index.html. Eta serves it, so no server is needed.",
      4000,
    ),
    tabId: text("From tabs or frame.tabId. Defaults to the tab used last.", 200),
    frameId: text(
      "Optional frame.id of the latest result: the action is refused if the page was operated since. Required with point.",
      200,
    ),
    ref: text(
      "Element from the snapshot, e.g. e12. observe: show only what it contains. evaluate: passed to the script as element.",
      200,
    ),
    point: Type.Optional(
      Type.Object(Point.properties, {
        description:
          "Pixels in the screenshot of the visible page returned with frameId, for targets without a ref.",
      }),
    ),
    toRef: text("drag: the element to drop on.", 200),
    toPoint: Type.Optional(Type.Object(Point.properties, { description: "drag: where to drop." })),
    inFrame: text("observe/wait/evaluate: only this iframe, e.g. f2.", 200),
    text: text(
      "fill/type: the text. dialog: the prompt answer. wait: text that should appear anywhere on the page.",
    ),
    values: strings("select: labels or values of the options.", 100),
    fields: Type.Optional(
      Type.Array(
        Type.Object(
          {
            ref: Type.String(),
            text: Type.Optional(Type.String({ maxLength: 16_000 })),
            values: Type.Optional(Type.Array(Type.String())),
            state: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        {
          minItems: 1,
          maxItems: 100,
          description:
            "fill_form: per field a ref and one of text, values (native list) or state (checkbox).",
        },
      ),
    ),
    files: strings("upload/drop: workspace files, or paths of earlier downloads.", 8),
    enter: flag("fill/type: press Enter afterwards."),
    keys: strings('press: one chord, e.g. ["Enter"], ["Shift","Tab"] or ["Meta","a"].', 8),
    button: Type.Optional(
      Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")]),
    ),
    count: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)])),
    modifiers: Type.Optional(Type.Array(Type.String(), { maxItems: 4 })),
    state: flag(
      "check: the wanted state. dialog: true accepts it. record: true starts, false stops.",
    ),
    deltaX: Type.Optional(Type.Number({ minimum: -20_000, maximum: 20_000 })),
    deltaY: Type.Optional(
      Type.Number({
        minimum: -20_000,
        maximum: 20_000,
        description: "scroll: positive moves down.",
      }),
    ),
    selector: text("wait: a CSS selector that should match a visible element.", 1000),
    pattern: text(
      "Part of an address, or a pattern with *. wait: the page's address. network: which requests. mock: which requests to answer.",
      2000,
    ),
    gone: flag("wait: wait until the text, selector or ref is no longer there."),
    ms: Type.Optional(Type.Number({ description: "wait: pause this long without a condition." })),
    timeoutMs: Type.Optional(Type.Number({ description: "wait: default 5000, at most 30000." })),
    script: text(
      "evaluate: JavaScript, an expression or statements; await and return work. The value is returned as JSON.",
    ),
    screenshot: Type.Optional(
      Type.Union([Type.Boolean(), Type.Literal("page"), Type.Literal("element")], {
        description:
          "Also return an image: true for the visible part, page for the whole page, element (observe) for ref.",
      }),
    ),
    find: text("observe: only lines containing this text, searched in the whole page.", 1000),
    interactive: flag("observe: only elements that can be operated."),
    depth: Type.Optional(Type.Number({ minimum: 1, maximum: 40, description: "observe: levels." })),
    fresh: flag("reload: ignore the cache."),
    level: Type.Optional(
      Type.Union(
        [
          Type.Literal("debug"),
          Type.Literal("info"),
          Type.Literal("warning"),
          Type.Literal("error"),
        ],
        { description: "logs: this level and worse." },
      ),
    ),
    limit: Type.Optional(
      Type.Number({
        multipleOf: 1,
        minimum: 1,
        maximum: 200,
        description: "Most entries to return.",
      }),
    ),
    id: text("network: a request from the list. analyze: a file from record.", 200),
    type: text("network: resource type, e.g. fetch, xhr, document, script, image.", 100),
    method: text("mock: only this HTTP method.", 20),
    status: Type.Optional(Type.Number({ multipleOf: 1, minimum: 200, maximum: 599 })),
    contentType: text("mock: default application/json.", 200),
    body: text("mock: the response body.", 200_000),
    fail: flag("mock: fail the request as if the network was down."),
    reset: flag("emulate/mock: remove everything set before."),
    device: Type.Optional(
      Type.Union([
        Type.Literal("iphone"),
        Type.Literal("android"),
        Type.Literal("ipad"),
        Type.Literal("desktop"),
      ]),
    ),
    width: Type.Optional(Type.Number({ multipleOf: 1, minimum: 200, maximum: 4000 })),
    height: Type.Optional(Type.Number({ multipleOf: 1, minimum: 200, maximum: 4000 })),
    mobile: flag("emulate: touch input and mobile layout for a custom size."),
    colorScheme: Type.Optional(Type.Union([Type.Literal("light"), Type.Literal("dark")])),
    reducedMotion: Type.Optional(Type.Boolean()),
    network: Type.Optional(
      Type.Union(
        [
          Type.Literal("offline"),
          Type.Literal("slow-3g"),
          Type.Literal("fast-3g"),
          Type.Literal("online"),
        ],
        { description: "emulate: connection speed." },
      ),
    ),
    cpuSlowdown: Type.Optional(
      Type.Number({ minimum: 1, maximum: 20, description: "emulate: how many times slower." }),
    ),
    kind: Type.Optional(
      Type.Union([Type.Literal("trace"), Type.Literal("cpu"), Type.Literal("heap")], {
        description:
          "record: heap is taken at once; trace and cpu run until stopped, at most 30 s.",
      }),
    ),
    name: text("analyze heap: objects whose name contains this.", 500),
    object: Type.Optional(
      Type.Number({ description: "analyze heap: references and retainers of this object id." }),
    ),
    before: text("analyze heap: id of an earlier snapshot to compare with.", 200),
  },
  { additionalProperties: false, [TOOL_INTENT]: true },
);
