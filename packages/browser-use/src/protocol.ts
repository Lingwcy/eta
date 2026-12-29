/** Whether an action reached the page. `unknown` must never be replayed without reading the page again. */
export type BrowserApplied = "no" | "yes" | "unknown";

export type BrowserErrorCode =
  | "invalid_input"
  | "busy"
  | "cancelled"
  /** The user pressed stop. Unlike `cancelled`, the run itself continues. */
  | "user_interrupted"
  | "stale_frame"
  | "stale_ref"
  | "target_not_found"
  | "target_closed"
  | "target_obscured"
  | "navigation_failed"
  | "timeout"
  | "approval_required"
  | "url_blocked"
  | "unsupported_action"
  | "eval_failed"
  | "dialog_open"
  | "unavailable";

export class BrowserError extends Error {
  readonly code: BrowserErrorCode;
  readonly applied: BrowserApplied;
  /** The URL the user has to approve; set with `approval_required`. */
  readonly url?: string;

  constructor(
    code: BrowserErrorCode,
    message: string,
    options: { applied?: BrowserApplied; url?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BrowserError";
    this.code = code;
    this.applied = options.applied ?? "no";
    if (options.url !== undefined) this.url = options.url;
  }
}

export interface BrowserPoint {
  x: number;
  y: number;
}

export interface BrowserTabInfo {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  /** Shown to the user right now. */
  visible: boolean;
}

/** One observation of one tab. Refs and points are only valid with the latest frame of that tab. */
export interface BrowserFrame {
  id: string;
  tabId: string;
  url: string;
  title: string;
  loading: boolean;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; width: number; height: number };
}

export interface BrowserImage {
  type: "image";
  data: string;
  mimeType: "image/jpeg";
}

export interface BrowserImageLimits {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  /** The visible part by default; `page` is the whole document, a ref is one element. */
  area?: "page" | { ref: string };
}

/** Narrows an observation. The result is then not the complete tree of the page. */
export interface BrowserView {
  /** Only this element and what it contains. */
  ref?: string;
  /** Only this frame, by its label in the snapshot, e.g. `f2`. */
  frame?: string;
  /** Only lines containing this text, with the elements around them. */
  find?: string;
  /** Only elements that can be operated. */
  interactive?: boolean;
  depth?: number;
}

export interface BrowserVerification {
  status: "satisfied" | "unsatisfied" | "unverified";
  /** The control already had the requested state, so nothing was sent. */
  noOp?: boolean;
  actual?: string;
}

export interface BrowserDialog {
  type: string;
  message: string;
  defaultPrompt?: string;
}

export interface BrowserLogEntry {
  source: "console" | "exception" | "network";
  level: "debug" | "info" | "warning" | "error";
  text: string;
  url?: string;
  line?: number;
  status?: number;
}

/** `text` and `selector` look in every readable frame unless one is named. */
export type BrowserCondition = { frame?: string } & (
  | { kind: "text"; text: string; gone?: boolean }
  | { kind: "selector"; selector: string; gone?: boolean }
  | { kind: "ref"; ref: string; gone?: boolean }
  /** Part of the address, or a pattern with `*`. */
  | { kind: "url"; text: string }
  | { kind: "loaded" }
  /** Holds once the time is over. */
  | { kind: "delay" }
);

type Target = { ref?: string; point?: BrowserPoint };
export type BrowserMouseButton = "left" | "right" | "middle";

export type BrowserInput =
  | ({
      action: "click";
      button?: BrowserMouseButton;
      count?: number;
      modifiers?: readonly string[];
    } & Target)
  | ({ action: "hover" } & Target)
  | ({ action: "scroll"; deltaX?: number; deltaY?: number } & Target)
  | { action: "fill"; ref: string; text: string; enter?: boolean }
  | { action: "type"; ref?: string; text: string; enter?: boolean }
  | { action: "press"; keys: readonly string[] }
  | { action: "select"; ref: string; values: readonly string[] }
  | { action: "check"; ref: string; state: boolean }
  | { action: "fill_form"; fields: readonly BrowserField[] }
  | { action: "drag"; from: Target; to: Target }
  /** Paths the caller has checked; the page receives their content. */
  | { action: "upload" | "drop"; ref: string; files: readonly string[] };

/** One value of a form: exactly one of the three. */
export interface BrowserField {
  ref: string;
  text?: string;
  values?: readonly string[];
  state?: boolean;
}

/** Fields left out keep their current value. */
export interface BrowserEmulation {
  device?: "iphone" | "android" | "ipad" | "desktop";
  width?: number;
  height?: number;
  mobile?: boolean;
  colorScheme?: "light" | "dark";
  reducedMotion?: boolean;
  network?: "offline" | "slow-3g" | "fast-3g" | "online";
  /** How many times slower scripts run. */
  cpuSlowdown?: number;
}

/** Answers matching requests of the page instead of the network. */
export interface BrowserRoute {
  /** Part of the address, or a pattern with `*`. */
  url: string;
  method?: string;
  status?: number;
  contentType?: string;
  body?: string;
  /** Fail the request as if the network was down. */
  fail?: boolean;
}

export interface BrowserRequest {
  id: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  error?: string;
  /** Answered by `BrowserRoute`. */
  mocked?: boolean;
  durationMs?: number;
  bytes?: number;
}

export type BrowserFileKind = "download" | "trace" | "cpu" | "heap";
export interface BrowserFile {
  id: string;
  kind: BrowserFileKind;
  name: string;
  state: "pending" | "completed" | "failed";
  bytes: number;
  path: string;
}

/** Which sites this call may read or open. Non-web schemes are refused regardless. */
export interface BrowserAccess {
  unrestricted: boolean;
  approvedOrigins: ReadonlySet<string>;
}

export interface BrowserObservation {
  frame: BrowserFrame;
  /** Always the complete tree of this frame, unless `truncated`. */
  snapshot: string;
  /** Changes since an earlier frame; usable only by a reader that saw that frame. */
  update?: { since: string; text: string };
  truncated: boolean;
  image?: BrowserImage;
  /** The page was too long to capture completely. */
  imageTruncated?: boolean;
  /** New console and network problems since the previous result for this tab. */
  problems: { count: number; recent: readonly BrowserLogEntry[] };
}

/** What an action or navigation led to. A dialog blocks the page, so it replaces the observation. */
export type BrowserResult = {
  applied?: BrowserApplied;
  verification?: BrowserVerification;
  /** Links the page tried to open in a new tab. Nothing was opened. */
  popups?: readonly string[];
  /** The page tried to leave for a site the user has not approved; it stayed where it was. */
  blocked?: string;
  /** The action was delivered, but the resulting page could not be read. */
  unreadable?: { code: BrowserErrorCode; message: string; url?: string };
  condition?: "satisfied" | "timeout";
  /** The page asked for files; give them to this element with `upload`. */
  fileChooser?: { ref: string; multiple: boolean };
  /** Files the page started to download. */
  downloads?: readonly BrowserFile[];
} & (
  | ({ dialog?: undefined } & Partial<BrowserObservation>)
  | { dialog: BrowserDialog; tabId: string }
);

/** One painted frame, encoded on demand. `crop` is in fractions of the frame. */
export type BrowserCapture = (options: {
  width: number;
  quality: number;
  crop?: { x: number; y: number; width: number; height: number };
}) => string;

export interface BrowserDownload {
  name: string;
  finished: Promise<{ completed: boolean; bytes: number }>;
}

/**
 * Chrome DevTools Protocol channel to exactly one page. Cross-site frames run in other processes
 * and have a session each, announced by `Target.attachedToTarget`.
 */
export interface CdpTransport {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    session?: string,
  ): Promise<T>;
  onEvent(
    listener: (method: string, params: Record<string, unknown>, session?: string) => void,
  ): () => void;
  onDetach(listener: (reason: string) => void): () => void;
  detach(): void;
}

/** A page owned by the host. The host keeps showing and closing it independently of any agent. */
export interface BrowserScreen {
  width: number;
  height: number;
  mobile: boolean;
}
export interface BrowserTab {
  readonly id: string;
  info(): BrowserTabInfo;
  /** Only one debugger can be attached; rejects with `busy` when another holds the page. */
  attach(): Promise<CdpTransport>;
  /** Resolves once the document is loaded, rejects with the network error otherwise. */
  load(url: string): Promise<void>;
  history(direction: "back" | "forward" | "reload"): boolean;
  /**
   * The last painted frame of the visible area, returned as an encoder to a base64 JPEG. CDP's own capture waits for a new frame, which a still background page never
   * produces.
   */
  capture(): Promise<BrowserCapture>;
  /** Bring the tab in front of the user. */
  show(): void;
  /** The operating system process that renders the page's main frame. */
  processId(): number;
  /** A returned path receives the download; otherwise the user is asked as usual. */
  onDownload(listener: (download: BrowserDownload) => string | undefined): () => void;
  /** While subscribed, links to new tabs are reported here instead of opening in front of the user. */
  onPopup(listener: (url: string) => void): () => void;
  /**
   * Show the page as a device of this size, or in the whole tab again. Returns how much smaller
   * than its size the device is drawn; `rescaled` reports later changes of that.
   */
  present(screen: BrowserScreen | undefined, rescaled: (scale: number) => void): number;
}

export interface BrowserHost {
  tabs(): readonly BrowserTab[];
  tab(id: string): BrowserTab | undefined;
  /** Add an empty tab without taking focus from the user. */
  open(url: string, signal: AbortSignal): Promise<BrowserTab>;
  close(id: string): void;
}
