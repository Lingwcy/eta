import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type IDisposable } from "@xterm/xterm";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useResolvedTheme } from "@/appearance";
import type { TerminalSessionStatus, TerminalStreamHub } from "@/agent/use-terminal";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { TERMINAL_FONT_FAMILY, terminalSearchDecorations, terminalThemes } from "./terminal-theme";

const ACK_BATCH_THRESHOLD = 5_000;
const ACK_IDLE_FLUSH_MS = 50;
const PASTE_CHUNK_SIZE = 4_096;
const WEBGL_ATLAS_RESET_PAGES = 32;
const MAX_WARM_WEBGL_CONTEXTS = 6;

interface WebglLease {
  readonly id: string;
  readonly isVisible: () => boolean;
  readonly dispose: () => void;
}

// Keep a small LRU of warm WebGL contexts across mounted terminals so switching between
// terminal tabs is instantaneous with zero DOM-to-WebGL swap flash, while staying well
// below Chromium's per-renderer WebGL context cap.
const warmWebglLeases = new Map<string, WebglLease>();

function touchWebglLease(lease: WebglLease) {
  warmWebglLeases.delete(lease.id);
  warmWebglLeases.set(lease.id, lease);
}

function releaseWebglLease(id: string) {
  warmWebglLeases.delete(id);
}

function evictWarmWebglIfNeeded(exceptId: string) {
  if (warmWebglLeases.size < MAX_WARM_WEBGL_CONTEXTS) return;
  for (const [id, lease] of warmWebglLeases) {
    if (id === exceptId || lease.isVisible()) continue;
    warmWebglLeases.delete(id);
    lease.dispose();
    if (warmWebglLeases.size < MAX_WARM_WEBGL_CONTEXTS) return;
  }
}

const MAC_APP_SHORTCUT_KEYS = new Set([
  "k",
  "w",
  "b",
  "n",
  "t",
  ",",
  "l",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
]);

function clampCols(cols: number) {
  return Math.min(500, Math.max(2, Math.trunc(cols)));
}

function clampRows(rows: number) {
  return Math.min(300, Math.max(1, Math.trunc(rows)));
}

function isAllowedExternalUrl(uri: string) {
  try {
    const parsed = new URL(uri);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

export interface TerminalKeyActionDeps {
  readonly isMac: boolean;
  readonly isWindows: boolean;
  readonly hasSelection: () => boolean;
  readonly getSelection: () => string;
  readonly clearSelection: () => void;
  readonly selectAll: () => void;
  readonly paste: (text: string) => void;
  readonly writeInput: (data: string) => void;
  readonly openSearch: () => void;
}

/** Platform-correct xterm custom key event handler; returns false to bypass xterm. */
export function handleTerminalKeyEvent(ev: KeyboardEvent, deps: TerminalKeyActionDeps): boolean {
  const key = ev.key.toLowerCase();
  const isKeyDown = ev.type === "keydown";

  // Always bubble Eta global toggle & tab navigation shortcuts out of xterm.
  if (
    ev.ctrlKey &&
    !ev.metaKey &&
    !ev.altKey &&
    !ev.shiftKey &&
    (ev.key === "`" || ev.code === "Backquote")
  ) {
    return false;
  }
  if (deps.isMac && ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "j") {
    return false;
  }
  if (ev.ctrlKey && !ev.metaKey && !ev.altKey && key === "tab") {
    return false;
  }
  if (deps.isMac && ev.metaKey && !ev.ctrlKey && !ev.altKey) {
    if (!ev.shiftKey && MAC_APP_SHORTCUT_KEYS.has(key)) return false;
    if (ev.shiftKey && key === "t") return false;
  }
  if (deps.isWindows && ev.altKey && !ev.ctrlKey && !ev.metaKey && key === "f4") {
    return false;
  }

  // Inline terminal search: Cmd+F on macOS, Ctrl+Shift+F on Windows/Linux.
  const isSearchShortcut = deps.isMac
    ? ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "f"
    : ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "f";
  if (isSearchShortcut) {
    if (isKeyDown) {
      ev.preventDefault();
      ev.stopPropagation();
      deps.openSearch();
    }
    return false;
  }

  // Shift+Tab must reach the PTY instead of moving DOM focus away from the terminal.
  if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === "Tab") {
    if (isKeyDown) ev.preventDefault();
    return true;
  }

  if (deps.isMac) {
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && key === "c") {
      return true;
    }
    if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
      if (key === "c") {
        if (isKeyDown && deps.hasSelection()) {
          ev.preventDefault();
          void navigator.clipboard?.writeText(deps.getSelection()).catch(() => {});
        }
        return false;
      }
      if (key === "v") {
        // Leave default paste unhandled so Chromium fires native bracketed paste into xterm.
        return false;
      }
      if (key === "a") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.selectAll();
        }
        return false;
      }
      if (ev.key === "ArrowLeft") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.writeInput("\x01");
        }
        return false;
      }
      if (ev.key === "ArrowRight") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.writeInput("\x05");
        }
        return false;
      }
      if (ev.key === "Backspace") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.writeInput("\x15");
        }
        return false;
      }
    }
    if (ev.altKey && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey) {
      if (ev.key === "ArrowLeft") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.writeInput("\x1bb");
        }
        return false;
      }
      if (ev.key === "ArrowRight") {
        if (isKeyDown) {
          ev.preventDefault();
          deps.writeInput("\x1bf");
        }
        return false;
      }
    }
    return true;
  }

  if (deps.isWindows) {
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && key === "c") {
      if (deps.hasSelection()) {
        if (isKeyDown) {
          ev.preventDefault();
          void navigator.clipboard?.writeText(deps.getSelection()).catch(() => {});
          deps.clearSelection();
        }
        return false;
      }
      return true;
    }
    if (ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "c") {
      if (isKeyDown && deps.hasSelection()) {
        ev.preventDefault();
        void navigator.clipboard?.writeText(deps.getSelection()).catch(() => {});
      }
      return false;
    }
    if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && key === "v") {
      return false;
    }
    if (ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "v") {
      if (isKeyDown) {
        ev.preventDefault();
        void navigator.clipboard
          ?.readText()
          .then((text) => {
            if (text) deps.paste(text);
          })
          .catch(() => {});
      }
      return false;
    }
    return true;
  }

  // Linux: Ctrl+C always stays SIGINT; Ctrl+Shift+C / Ctrl+Shift+V handle clipboard.
  if (ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && key === "c") {
    return true;
  }
  if (ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "c") {
    if (isKeyDown && deps.hasSelection()) {
      ev.preventDefault();
      void navigator.clipboard?.writeText(deps.getSelection()).catch(() => {});
    }
    return false;
  }
  if (ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "v") {
    if (isKeyDown) {
      ev.preventDefault();
      void navigator.clipboard
        ?.readText()
        .then((text) => {
          if (text) deps.paste(text);
        })
        .catch(() => {});
    }
    return false;
  }

  return true;
}

export interface TerminalViewProps {
  readonly terminalId: string;
  readonly visible: boolean;
  readonly status: TerminalSessionStatus;
  readonly searchOpen: boolean;
  readonly onSearchOpenChange: (open: boolean) => void;
  readonly onSelectionChange: (text: string) => void;
  readonly onTitleChange?: (title: string) => void;
  readonly streamHub: TerminalStreamHub;
}

export function TerminalView({
  terminalId,
  visible,
  status,
  searchOpen,
  onSearchOpenChange,
  onSelectionChange,
  onTitleChange,
  streamHub,
}: TerminalViewProps) {
  useTranslation();
  const resolvedTheme = useResolvedTheme();
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  const wrapperRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const webglDisposablesRef = useRef<IDisposable[]>([]);
  // Per-instance WebGL context-loss fallback — never a global latch across terminals.
  const webglDisabledForInstanceRef = useRef(false);
  const lastFitSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const onSearchOpenChangeRef = useRef(onSearchOpenChange);
  onSearchOpenChangeRef.current = onSearchOpenChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;

  const [focused, setFocused] = useState(false);
  const [contentSkipped, setContentSkipped] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{ index: number; count: number }>({
    index: -1,
    count: 0,
  });

  const disposeWebgl = useCallback(() => {
    releaseWebglLease(terminalId);
    for (const disposable of webglDisposablesRef.current.splice(0)) {
      try {
        disposable.dispose();
      } catch {
        // Ignore disposal errors from a lost WebGL context.
      }
    }
    const addon = webglAddonRef.current;
    webglAddonRef.current = null;
    if (addon) {
      try {
        addon.dispose();
      } catch {
        // Ignore disposal errors from a lost WebGL context.
      }
    }
  }, [terminalId]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    setReducedMotion(media.matches);
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);

  // Track Chromium content-visibility skipping so WebGL detaches automatically when offscreen.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const onContentVisibility = (event: Event) => {
      const skipped = Boolean((event as Event & { skipped?: boolean }).skipped);
      setContentSkipped(skipped);
    };
    wrapper.addEventListener("contentvisibilityautostatechange", onContentVisibility);
    return () => {
      wrapper.removeEventListener("contentvisibilityautostatechange", onContentVisibility);
    };
  }, []);

  // Mount and own one xterm.js instance per terminalId.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let lastCols = 0;
    let lastRows = 0;
    let pendingAck = 0;
    let ackTimer: number | null = null;
    let resizeFrame: number | null = null;
    let resizeDebounceTimer: number | null = null;
    let hasInitialFit = false;

    const pasteQueue: string[] = [];
    let pasteTimer: number | null = null;

    const flushAck = () => {
      if (ackTimer !== null) {
        window.clearTimeout(ackTimer);
        ackTimer = null;
      }
      if (pendingAck <= 0) return;
      const amount = pendingAck;
      pendingAck = 0;
      window.eta?.terminalAck?.(terminalId, amount);
    };

    const drainPasteQueue = () => {
      pasteTimer = null;
      if (disposed || pasteQueue.length === 0) return;
      const nextChunk = pasteQueue.shift()!;
      window.eta?.terminalWrite?.(terminalId, nextChunk);
      if (pasteQueue.length > 0) {
        pasteTimer = window.setTimeout(drainPasteQueue, 0);
      }
    };

    const writeToPtyChunked = (data: string) => {
      if (disposed || !data) return;
      if (data.length <= PASTE_CHUNK_SIZE && pasteQueue.length === 0) {
        window.eta?.terminalWrite?.(terminalId, data);
        return;
      }
      for (let offset = 0; offset < data.length; offset += PASTE_CHUNK_SIZE) {
        pasteQueue.push(data.slice(offset, offset + PASTE_CHUNK_SIZE));
      }
      if (pasteTimer === null) {
        pasteTimer = window.setTimeout(drainPasteQueue, 0);
      }
    };

    let term: Terminal | null = null;
    const disposables: IDisposable[] = [];

    try {
      Terminal.strings.promptLabel = t("terminal:view.promptLabel");
      Terminal.strings.tooMuchOutput = t("terminal:view.tooMuchOutput");

      term = new Terminal({
        allowProposedApi: true,
        cursorBlink: false,
        cursorStyle: "bar",
        cursorInactiveStyle: "outline",
        fontFamily: TERMINAL_FONT_FAMILY,
        fontSize: 13,
        lineHeight: 1.45,
        scrollback: 10_000,
        theme: terminalThemes[resolvedThemeRef.current],
        macOptionIsMeta: false,
        macOptionClickForcesSelection: true,
        linkHandler: {
          activate(event, uri) {
            if ((event.metaKey || event.ctrlKey) && isAllowedExternalUrl(uri)) {
              void window.eta?.openExternalUrl?.(uri);
            }
          },
        },
      });

      const fitAddon = new FitAddon();
      const searchAddon = new SearchAddon();
      const unicode11Addon = new Unicode11Addon();
      const webLinksAddon = new WebLinksAddon((event, uri) => {
        if ((event.metaKey || event.ctrlKey) && isAllowedExternalUrl(uri)) {
          void window.eta?.openExternalUrl?.(uri);
        }
      });

      term.loadAddon(unicode11Addon);
      term.unicode.activeVersion = "11";
      term.loadAddon(fitAddon);
      term.loadAddon(searchAddon);
      term.loadAddon(webLinksAddon);
      term.open(host);

      termRef.current = term;
      fitAddonRef.current = fitAddon;
      searchAddonRef.current = searchAddon;

      const userAgent = navigator.userAgent;
      const isMac = userAgent.includes("Mac");
      const isWindows = userAgent.includes("Windows");

      const mountedTerm = term;
      mountedTerm.attachCustomKeyEventHandler((event) =>
        handleTerminalKeyEvent(event, {
          isMac,
          isWindows,
          hasSelection: () => mountedTerm.hasSelection(),
          getSelection: () => mountedTerm.getSelection(),
          clearSelection: () => mountedTerm.clearSelection(),
          selectAll: () => mountedTerm.selectAll(),
          paste: (text) => mountedTerm.paste(text),
          writeInput: writeToPtyChunked,
          openSearch: () => onSearchOpenChangeRef.current(true),
        }),
      );

      disposables.push(
        mountedTerm.onData((data) => writeToPtyChunked(data)),
        mountedTerm.onBinary((data) => writeToPtyChunked(data)),
        mountedTerm.onResize(({ cols, rows }) => {
          const clampedCols = clampCols(cols);
          const clampedRows = clampRows(rows);
          if (clampedCols === lastCols && clampedRows === lastRows) return;
          lastCols = clampedCols;
          lastRows = clampedRows;
          window.eta?.terminalResize?.(terminalId, clampedCols, clampedRows);
        }),
        mountedTerm.onSelectionChange(() => {
          onSelectionChangeRef.current(mountedTerm.getSelection());
        }),
        mountedTerm.onTitleChange((title) => {
          onTitleChangeRef.current?.(title);
        }),
        searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
          setSearchResult({ index: resultIndex, count: resultCount });
        }),
      );

      const safeFit = () => {
        if (disposed || !visibleRef.current) return;
        const width = host.clientWidth;
        const height = host.clientHeight;
        if (width <= 0 || height <= 0) return;
        try {
          fitAddon.fit();
          lastFitSizeRef.current = { width, height };
          hasInitialFit = true;
        } catch {
          // Ignore layout race in headless/non-canvas environments.
        }
      };

      const scheduleFitImmediate = () => {
        if (resizeDebounceTimer !== null) {
          window.clearTimeout(resizeDebounceTimer);
          resizeDebounceTimer = null;
        }
        if (resizeFrame !== null) return;
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = null;
          safeFit();
        });
      };

      // Debounce continuous ResizeObserver events so sidebar width dragging stays locked at 120fps
      // without per-frame WebGL buffer reallocation or SIGWINCH prompt redraw storms.
      const scheduleFitDebounced = () => {
        if (!hasInitialFit) {
          scheduleFitImmediate();
          return;
        }
        if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
        resizeDebounceTimer = window.setTimeout(() => {
          resizeDebounceTimer = null;
          scheduleFitImmediate();
        }, 75);
      };

      const observer =
        typeof ResizeObserver === "undefined"
          ? undefined
          : new ResizeObserver(scheduleFitDebounced);
      observer?.observe(host);
      disposables.push({ dispose: () => observer?.disconnect() });

      scheduleFitImmediate();
    } catch {
      // jsdom or headless environments without canvas measurements safely degrade.
      term = null;
      termRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
    }

    const activeTerm = term;
    const detachStream = streamHub.attach(terminalId, {
      write: (chunk) => {
        if (disposed) return;
        if (!activeTerm) {
          pendingAck += chunk.length;
          if (pendingAck >= ACK_BATCH_THRESHOLD) flushAck();
          else if (ackTimer === null) ackTimer = window.setTimeout(flushAck, ACK_IDLE_FLUSH_MS);
          return;
        }
        activeTerm.write(chunk, () => {
          if (disposed) return;
          pendingAck += chunk.length;
          if (pendingAck >= ACK_BATCH_THRESHOLD) {
            flushAck();
          } else if (ackTimer === null) {
            ackTimer = window.setTimeout(flushAck, ACK_IDLE_FLUSH_MS);
          }
        });
      },
      clear: () => {
        try {
          activeTerm?.clear();
        } catch {
          // Ignore clear errors if disposed.
        }
      },
      focus: () => {
        try {
          activeTerm?.focus();
        } catch {
          // Ignore focus errors if disposed.
        }
      },
      readBuffer: (maxLines = 120) => {
        if (!activeTerm) return "";
        try {
          const buffer = activeTerm.buffer.active;
          const total = buffer.length;
          const lines: string[] = [];
          for (let index = total - 1; index >= 0 && lines.length < maxLines; index--) {
            const line = buffer.getLine(index)?.translateToString(true) ?? "";
            if (lines.length === 0 && !line.trim()) continue;
            lines.push(line);
          }
          lines.reverse();
          return lines.join("\n");
        } catch {
          return "";
        }
      },
    });

    return () => {
      disposed = true;
      detachStream();
      if (ackTimer !== null) window.clearTimeout(ackTimer);
      if (pasteTimer !== null) window.clearTimeout(pasteTimer);
      if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      pasteQueue.length = 0;
      disposeWebgl();
      for (const disposable of disposables) {
        try {
          disposable.dispose();
        } catch {
          // Ignore cleanup errors.
        }
      }
      termRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
      try {
        activeTerm?.dispose();
      } catch {
        // Ignore disposal errors in non-DOM test environments.
      }
    };
  }, [terminalId, streamHub, disposeWebgl]);

  // Sync theme changes dynamically without recreating the terminal or losing scrollback.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = terminalThemes[resolvedTheme];
  }, [resolvedTheme]);

  // Resting UI idle discipline: blink cursor only when visible, focused, and motion allowed.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = Boolean(
      visible && focused && !reducedMotion && status === "running",
    );
  }, [visible, focused, reducedMotion, status]);

  // Fit synchronously before paint only if dimensions changed while hidden, then focus.
  useLayoutEffect(() => {
    if (!visible) return;
    const host = hostRef.current;
    const fitAddon = fitAddonRef.current;
    const term = termRef.current;
    if (host && fitAddon && term) {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (
        width > 0 &&
        height > 0 &&
        (width !== lastFitSizeRef.current.width || height !== lastFitSizeRef.current.height)
      ) {
        try {
          fitAddon.fit();
          lastFitSizeRef.current = { width, height };
        } catch {
          // Ignore layout errors during transition.
        }
      }
      if (!searchOpenRef.current) {
        try {
          term.focus();
        } catch {
          // Ignore focus errors in headless environments.
        }
      }
    }
  }, [visible]);

  // Re-sync measured dimensions once the backend PTY transitions to running.
  useEffect(() => {
    if (status !== "running") return;
    const term = termRef.current;
    if (!term) return;
    const host = hostRef.current;
    const fitAddon = fitAddonRef.current;
    if (visible && host && fitAddon && host.clientWidth > 0 && host.clientHeight > 0) {
      try {
        fitAddon.fit();
        lastFitSizeRef.current = { width: host.clientWidth, height: host.clientHeight };
      } catch {
        // Ignore layout errors in headless environments.
      }
    }
    window.eta?.terminalResize?.(terminalId, clampCols(term.cols), clampRows(term.rows));
  }, [status, terminalId, visible]);

  // Warm LRU WebGL lifecycle: mount before paint when active, keep warm while switching tabs
  // to avoid DOM-to-WebGL flash, and release when offscreen (contentSkipped) or evicted.
  useLayoutEffect(() => {
    if (contentSkipped) {
      disposeWebgl();
      return;
    }
    if (!visible) return;
    if (webglDisabledForInstanceRef.current) return;

    const lease: WebglLease = {
      id: terminalId,
      isVisible: () => visibleRef.current,
      dispose: disposeWebgl,
    };

    if (webglAddonRef.current) {
      touchWebglLease(lease);
      return;
    }

    const term = termRef.current;
    const host = hostRef.current;
    if (!term || !host || host.clientWidth <= 0 || host.clientHeight <= 0) return;

    evictWarmWebglIfNeeded(terminalId);

    try {
      const addon = new WebglAddon();
      let atlasPages = 0;
      const atlasDisposable = addon.onAddTextureAtlasCanvas(() => {
        atlasPages += 1;
        if (atlasPages >= WEBGL_ATLAS_RESET_PAGES) {
          atlasPages = 0;
          queueMicrotask(() => {
            if (webglAddonRef.current === addon) {
              try {
                addon.clearTextureAtlas();
              } catch {
                // Ignore if disposed before microtask runs.
              }
            }
          });
        }
      });
      const contextLossDisposable = addon.onContextLoss(() => {
        webglDisabledForInstanceRef.current = true;
        disposeWebgl();
        const active = termRef.current;
        if (active && active.rows > 0) {
          try {
            active.refresh(0, active.rows - 1);
          } catch {
            // Ignore if terminal was disposed.
          }
        }
      });
      term.loadAddon(addon);
      webglAddonRef.current = addon;
      webglDisposablesRef.current = [atlasDisposable, contextLossDisposable];
      touchWebglLease(lease);
    } catch {
      // Fall back to DOM renderer for this terminal instance only.
      webglDisabledForInstanceRef.current = true;
    }
  }, [visible, contentSkipped, terminalId, disposeWebgl]);

  // Focus inline search bar when opened; clear decorations when closed.
  useEffect(() => {
    if (searchOpen) {
      const frame = requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
      return () => cancelAnimationFrame(frame);
    }
    searchAddonRef.current?.clearDecorations();
    setSearchResult({ index: -1, count: 0 });
  }, [searchOpen]);

  const runSearch = useCallback(
    (direction: "next" | "previous", query: string, incremental = false) => {
      const addon = searchAddonRef.current;
      if (!addon) return;
      if (!query) {
        addon.clearDecorations();
        setSearchResult({ index: -1, count: 0 });
        return;
      }
      const options = {
        incremental,
        decorations: terminalSearchDecorations[resolvedThemeRef.current],
      };
      if (direction === "next") addon.findNext(query, options);
      else addon.findPrevious(query, options);
    },
    [],
  );

  const closeSearch = useCallback(() => {
    searchAddonRef.current?.clearDecorations();
    setSearchResult({ index: -1, count: 0 });
    onSearchOpenChange(false);
    termRef.current?.focus();
  }, [onSearchOpenChange]);

  return (
    <div
      ref={wrapperRef}
      data-terminal-id={terminalId}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface [content-visibility:auto] [contain-intrinsic-size:auto_none_auto_240px]"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      {searchOpen && (
        <div
          role="search"
          className="absolute top-2.5 right-3 z-20 flex items-center gap-1 rounded-xl bg-raised/92 px-2.5 py-1 ring-1 ring-contrast/[0.08] shadow-popup backdrop-blur-xl transition-[box-shadow] duration-(--eta-duration-fast) focus-within:ring-contrast/[0.14] motion-safe:transition-[opacity,translate,box-shadow] motion-safe:ease-(--eta-ease-out) motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0"
        >
          <Search size={13} aria-hidden="true" className="shrink-0 text-subtle" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            aria-label={t("terminal:search.ariaLabel")}
            placeholder={t("terminal:search.placeholder")}
            onChange={(event) => {
              const next = event.target.value;
              setSearchQuery(next);
              runSearch("next", next, true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                runSearch(event.shiftKey ? "previous" : "next", searchQuery);
              } else if (event.key === "Escape") {
                event.preventDefault();
                closeSearch();
              }
            }}
            className="h-6 w-44 bg-transparent px-1 text-xs text-heading outline-none placeholder:text-muted"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              aria-label={t("common:searchInput.clear")}
              title={t("common:searchInput.clear")}
              onClick={() => {
                setSearchQuery("");
                runSearch("next", "", true);
                searchInputRef.current?.focus();
              }}
              className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-contrast/[0.08] text-subtle outline-none transition-[background-color,color] duration-(--eta-duration-fast) hover:bg-contrast/[0.14] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
            >
              <X size={10} strokeWidth={2.2} aria-hidden="true" />
            </button>
          )}
          {searchQuery.length > 0 && (
            <span
              className={`shrink-0 text-[11px] tabular-nums ${
                searchResult.count > 0 && searchResult.index >= 0
                  ? "min-w-10 px-1 text-right text-subtle"
                  : "rounded-full bg-danger-tint-50 px-1.5 py-0.5 font-medium text-danger-text-700"
              }`}
            >
              {searchResult.count > 0 && searchResult.index >= 0
                ? t("terminal:search.matchCount", {
                    current: searchResult.index + 1,
                    total: searchResult.count,
                  })
                : t("terminal:search.noResults")}
            </span>
          )}
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-contrast/10" />
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("terminal:search.previous")}
            title={t("terminal:search.previous")}
            disabled={!searchQuery}
            onClick={() => runSearch("previous", searchQuery)}
          >
            <ChevronUp size={13} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("terminal:search.next")}
            title={t("terminal:search.next")}
            disabled={!searchQuery}
            onClick={() => runSearch("next", searchQuery)}
          >
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("terminal:search.close")}
            title={t("terminal:search.close")}
            onClick={closeSearch}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      )}
      <div
        ref={hostRef}
        className="min-h-0 flex-1 overflow-hidden px-3.5 py-2.5"
        onClick={() => {
          if (!searchOpen) termRef.current?.focus();
        }}
      />
    </div>
  );
}
