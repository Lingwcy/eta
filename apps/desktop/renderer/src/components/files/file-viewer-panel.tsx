import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getSharedHighlighter, type ThemedToken } from "@pierre/diffs";
import {
  Check,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  FileDiff,
  Folder,
  RotateCw,
  Search,
  X,
} from "lucide-react";
import { useResolvedTheme } from "@/appearance";
import { InspectorToolbar } from "@/components/inspector/inspector-tabs";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToastNotice } from "@/components/ui/toast";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { OpenFileTab } from "@/agent/use-file-viewer";
import type {
  FileEditorOption,
  OpenFileTargetMode,
  WorkspaceFilePreviewResult,
} from "../../../../src/shared/workspace-files.ts";
import {
  applyFileFindHighlights,
  clearFileFindHighlights,
  EMPTY_FILE_FIND_RESULT,
  findFileMatches,
  readFileSelectionQuery,
  reconcileFileFindIndex,
  shouldHandleFileFindShortcut,
  stepFileFindIndex,
  type FileFindMatch,
} from "./file-find";
import { FileFindBar } from "./file-find-bar";
import { FileTypeIcon } from "./file-type-icon";

interface HighlightState {
  readonly content: string;
  readonly language: string;
  readonly theme: string;
  readonly tokens: ThemedToken[][];
}

function splitPathSegments(path: string, rootName?: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (!rootName) return parts;
  return parts[0] === rootName ? parts : [rootName, ...parts];
}

export function FileViewerPanel({
  tabs,
  active,
  refreshRevision,
  onSelect,
  onClose,
  onRefresh,
  changedPaths,
  onOpenDiff,
  editors,
  cloud,
  visible = true,
}: {
  tabs: readonly OpenFileTab[];
  active: OpenFileTab;
  refreshRevision: number;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onRefresh: (key: string) => void;
  changedPaths?: ReadonlySet<string>;
  onOpenDiff?: (path: string) => void;
  editors: readonly FileEditorOption[];
  cloud: boolean;
  visible?: boolean;
}) {
  useTranslation();
  const theme = useResolvedTheme() === "dark" ? "pierre-dark" : "pierre-light";
  const resourceIdentity = JSON.stringify([active.key, active.workspaceId ?? "", active.path]);

  const [loaded, setLoaded] = useState<{
    readonly identity: string;
    readonly result: WorkspaceFilePreviewResult;
  }>();
  const [loadingIdentity, setLoadingIdentity] = useState<string>();
  const [readError, setReadError] = useState<{
    readonly identity: string;
    readonly message: Message;
  }>();
  const [actionError, setActionError] = useState<Message>();
  const [highlight, setHighlight] = useState<HighlightState>();
  const [copiedPath, setCopiedPath] = useState<string>();
  const [copyStatus, setCopyStatus] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [findFocusRequestId, setFindFocusRequestId] = useState(0);
  const [scrollMatchRequestId, setScrollMatchRequestId] = useState(0);
  const [findSelection, setFindSelection] = useState<{
    readonly identity: string;
    readonly query: string;
    readonly matchCase: boolean;
    readonly index: number;
    readonly preferredMatch?: FileFindMatch;
  }>({ identity: "", query: "", matchCase: false, index: -1 });
  const copyTimerRef = useRef<number | undefined>(undefined);
  const panelRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const targetLineRef = useRef<HTMLDivElement>(null);
  const activeMatchLineRef = useRef<HTMLDivElement>(null);
  const highlightOwnerRef = useRef(Symbol("file-find"));
  const breadcrumbNavRef = useRef<HTMLElement>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setLoadingIdentity(resourceIdentity);
    setReadError((current) => (current?.identity === resourceIdentity ? undefined : current));
    void window.eta
      .readWorkspaceFile({ workspaceId: active.workspaceId, path: active.path })
      .then((result) => {
        if (cancelled) return;
        setLoaded({ identity: resourceIdentity, result });
        setLoadingIdentity((current) => (current === resourceIdentity ? undefined : current));
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setReadError({
          identity: resourceIdentity,
          message: describeError(cause, localizedMessage("inspector:fileViewer.reason.unreadable")),
        });
        setLoadingIdentity((current) => (current === resourceIdentity ? undefined : current));
      });
    return () => {
      cancelled = true;
    };
  }, [resourceIdentity, active.workspaceId, active.path, refreshRevision]);

  const preview = loaded?.identity === resourceIdentity ? loaded.result : undefined;
  const activeError = readError?.identity === resourceIdentity ? readError.message : undefined;
  const isInitialLoading = loadingIdentity === resourceIdentity && !preview;

  const readyPreview = preview?.status === "ready" ? preview : undefined;
  useEffect(() => {
    const language = readyPreview?.language;
    const content = readyPreview?.content;
    if (
      !language ||
      content === undefined ||
      content.length > 100_000 ||
      content.split("\n").some((line) => line.length > 2000)
    )
      return;
    let activeLoad = true;
    void getSharedHighlighter({
      themes: [theme],
      langs: [language.toLowerCase()],
      preferredHighlighter: "shiki-js",
    })
      .then((highlighter) => {
        if (!activeLoad) return;
        const tokenized = highlighter.codeToTokens(content, {
          lang: language.toLowerCase(),
          theme,
        });
        if (activeLoad) setHighlight({ content, language, theme, tokens: tokenized.tokens });
      })
      .catch(() => {
        // Unknown languages fall back to plain monospace rendering.
      });
    return () => {
      activeLoad = false;
    };
  }, [readyPreview?.content, readyPreview?.language, theme]);

  const targetStart = active.line;
  const targetEnd =
    active.endLine && targetStart && active.endLine >= targetStart ? active.endLine : targetStart;

  useEffect(() => {
    if (!targetStart || !readyPreview) return;
    targetLineRef.current?.scrollIntoView?.({ block: "center" });
  }, [active.requestId, targetStart, readyPreview]);

  const lines = useMemo(
    () =>
      readyPreview ? (readyPreview.content === "" ? [] : readyPreview.content.split("\n")) : [],
    [readyPreview],
  );
  const tokens =
    readyPreview &&
    highlight?.content === readyPreview.content &&
    highlight.language === readyPreview.language &&
    highlight.theme === theme
      ? highlight.tokens
      : undefined;

  const findActive = visible && findOpen && Boolean(readyPreview);
  const findResult = useMemo(
    () =>
      findActive && findQuery.length > 0
        ? findFileMatches(lines, findQuery, { matchCase })
        : EMPTY_FILE_FIND_RESULT,
    [findActive, findQuery, lines, matchCase],
  );

  const activeMatchIndex = useMemo(() => {
    if (!findActive || findResult.matches.length === 0) return -1;
    if (
      findSelection.identity === resourceIdentity &&
      findSelection.query === findQuery &&
      findSelection.matchCase === matchCase
    ) {
      return reconcileFileFindIndex(
        findSelection.preferredMatch,
        findResult.matches,
        findSelection.index,
      );
    }
    return 0;
  }, [findActive, findQuery, findResult.matches, findSelection, matchCase, resourceIdentity]);

  const activeMatch = activeMatchIndex >= 0 ? findResult.matches[activeMatchIndex] : undefined;
  const activeMatchLineNumber = activeMatch?.lineNumber;

  const openFind = useCallback(() => {
    if (!readyPreview) return;
    const selected = readFileSelectionQuery(viewportRef.current, window.getSelection());
    if (selected) {
      setFindQuery(selected);
      setScrollMatchRequestId((id) => id + 1);
    }
    setFindOpen(true);
    setFindFocusRequestId((id) => id + 1);
  }, [readyPreview]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    viewportRef.current?.focus({ preventScroll: true });
  }, []);

  const handleToggleFind = useCallback(() => {
    if (findOpen) closeFind();
    else openFind();
  }, [closeFind, findOpen, openFind]);

  const handleFindQueryChange = useCallback((nextQuery: string) => {
    setFindQuery(nextQuery);
    setScrollMatchRequestId((id) => id + 1);
  }, []);

  const handleToggleMatchCase = useCallback(() => {
    setMatchCase((current) => !current);
    setScrollMatchRequestId((id) => id + 1);
  }, []);

  const handleStepMatch = useCallback(
    (delta: 1 | -1) => {
      if (findResult.matches.length === 0) return;
      const nextIndex = stepFileFindIndex(activeMatchIndex, findResult.matches.length, delta);
      if (nextIndex < 0) return;
      setFindSelection({
        identity: resourceIdentity,
        query: findQuery,
        matchCase,
        index: nextIndex,
        preferredMatch: findResult.matches[nextIndex],
      });
      setScrollMatchRequestId((id) => id + 1);
    },
    [activeMatchIndex, findQuery, findResult.matches, matchCase, resourceIdentity],
  );

  useEffect(() => {
    if (!visible) return;
    const mac =
      typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shouldHandleFileFindShortcut(event, {
        mac,
        findOpen: findOpen && Boolean(readyPreview),
        roots: [panelRef.current, toolbarRef.current],
      });
      if (!action) return;
      if (action === "open") {
        if (!readyPreview) return;
        event.preventDefault();
        openFind();
      } else if (action === "next" || action === "previous") {
        event.preventDefault();
        handleStepMatch(action === "next" ? 1 : -1);
      } else if (action === "close") {
        event.preventDefault();
        closeFind();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeFind, findOpen, handleStepMatch, openFind, readyPreview, visible]);

  useEffect(() => {
    const owner = highlightOwnerRef.current;
    if (!findActive || findResult.matches.length === 0) {
      clearFileFindHighlights(owner);
      return;
    }
    applyFileFindHighlights({
      root: viewportRef.current,
      matches: findResult.matches,
      activeIndex: activeMatchIndex,
      owner,
    });
  }, [activeMatchIndex, findActive, findResult.matches, resourceIdentity, tokens]);

  useEffect(() => {
    const owner = highlightOwnerRef.current;
    return () => clearFileFindHighlights(owner);
  }, []);

  useEffect(() => {
    if (!findActive || activeMatchLineNumber === undefined) return;
    activeMatchLineRef.current?.scrollIntoView?.({ block: "center" });
  }, [activeMatchLineNumber, findActive, scrollMatchRequestId]);

  const breadcrumbSegments = useMemo(() => {
    if (readyPreview) return splitPathSegments(readyPreview.displayPath, readyPreview.rootName);
    if (preview) return splitPathSegments(preview.displayPath);
    return splitPathSegments(active.path);
  }, [readyPreview, preview, active.path]);

  useEffect(() => {
    const nav = breadcrumbNavRef.current;
    if (!nav) return;
    nav.scrollLeft = nav.scrollWidth;
  }, [breadcrumbSegments]);

  const canViewDiff = Boolean(
    readyPreview && onOpenDiff && changedPaths?.has(readyPreview.displayPath),
  );
  const primaryEditor = editors.find((editor) => editor.id === "vscode") ?? editors[0];
  const copyTarget = readyPreview?.displayPath ?? preview?.displayPath ?? active.path;
  const isCopied = copiedPath === copyTarget;

  const openExternal = (mode: OpenFileTargetMode) => {
    setActionError(undefined);
    void window.eta
      .openFileTarget({
        workspaceId: active.workspaceId,
        path: active.path,
        ...(active.line ? { line: active.line } : {}),
        ...(active.column ? { column: active.column } : {}),
        mode,
      })
      .catch((cause: unknown) => {
        setActionError(describeError(cause, localizedMessage("chat:markdownLink.cannotOpenFile")));
      });
  };

  return (
    <div
      ref={panelRef}
      data-file-viewer-panel
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <ToastNotice message={actionError} />
      <InspectorToolbar>
        <div
          ref={toolbarRef}
          data-file-viewer-panel
          className="flex min-w-0 flex-1 items-center gap-0.5"
        >
          <div
            role="tablist"
            aria-label={t("inspector:inspectorTabs.files")}
            className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto pr-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((tab) => {
              const selected = tab.key === active.key;
              return (
                <div
                  key={tab.key}
                  className={cn(
                    "group flex h-6 max-w-44 shrink-0 items-center rounded-md text-xs transition-colors duration-(--eta-duration-fast)",
                    selected
                      ? "bg-contrast/[0.07] font-medium text-heading"
                      : "text-subtle hover:bg-contrast/[0.045] hover:text-heading",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    title={tab.path}
                    onClick={() => onSelect(tab.key)}
                    className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-l-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                  >
                    <FileTypeIcon name={tab.name} size={13} />
                    <span className="truncate">{tab.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t("inspector:fileViewer.closeTab", { name: tab.name })}
                    onClick={() => onClose(tab.key)}
                    className={cn(
                      "mr-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted outline-none transition-[opacity,background-color,color] duration-(--eta-duration-fast) hover:bg-contrast/[0.08] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400",
                      selected
                        ? "opacity-80 hover:opacity-100"
                        : "opacity-0 group-hover:opacity-80 focus:opacity-100 hover:opacity-100",
                    )}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            selected={findOpen && Boolean(readyPreview)}
            aria-pressed={findOpen && Boolean(readyPreview)}
            aria-label={t("inspector:fileViewer.find")}
            title={t("inspector:fileViewer.find")}
            disabled={!readyPreview}
            onClick={handleToggleFind}
          >
            <Search size={13} aria-hidden="true" />
          </Button>
          {canViewDiff && readyPreview && (
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("inspector:fileViewer.viewDiff")}
              title={t("inspector:fileViewer.viewDiff")}
              onClick={() => onOpenDiff?.(readyPreview.displayPath)}
            >
              <FileDiff size={14} aria-hidden="true" />
            </Button>
          )}
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("inspector:fileViewer.refresh")}
            title={t("inspector:fileViewer.refresh")}
            onClick={() => onRefresh(active.key)}
          >
            <RotateCw
              size={13}
              className={
                loadingIdentity === resourceIdentity ? "motion-safe:animate-spin" : undefined
              }
              aria-hidden="true"
            />
          </Button>
        </div>
      </InspectorToolbar>

      <div className="flex h-8 shrink-0 items-center gap-2 bg-contrast/[0.025] px-3">
        <nav
          ref={breadcrumbNavRef}
          aria-label={t("inspector:fileViewer.breadcrumb")}
          className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <ol className="flex items-center gap-1 whitespace-nowrap text-xs text-subtle">
            {breadcrumbSegments.map((segment, index) => {
              const last = index === breadcrumbSegments.length - 1;
              return (
                <li key={`${index}:${segment}`} className="flex items-center gap-1">
                  {index > 0 && (
                    <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
                  )}
                  {last ? (
                    <span
                      aria-current="page"
                      className="flex items-center gap-1.5 font-medium text-heading"
                    >
                      <FileTypeIcon name={segment} size={13} />
                      <span>{segment}</span>
                    </span>
                  ) : (
                    <span>{segment}</span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={
              isCopied ? t("inspector:fileViewer.copiedPath") : t("inspector:fileViewer.copyPath")
            }
            title={
              isCopied ? t("inspector:fileViewer.copiedPath") : t("inspector:fileViewer.copyPath")
            }
            onClick={() => {
              void navigator.clipboard
                ?.writeText(copyTarget)
                .then(() => {
                  if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
                  setCopiedPath(copyTarget);
                  setCopyStatus(t("inspector:fileViewer.copiedPath"));
                  copyTimerRef.current = window.setTimeout(() => {
                    setCopiedPath(undefined);
                    setCopyStatus("");
                    copyTimerRef.current = undefined;
                  }, 1500);
                })
                .catch(() => setCopiedPath(undefined));
            }}
          >
            {isCopied ? (
              <Check size={13} className="text-success-text-600" aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
          </Button>
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {copyStatus}
          </span>
          {!cloud && (
            <>
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                aria-label={
                  navigator.userAgent.includes("Mac")
                    ? t("chat:markdownLink.showInFinder")
                    : t("chat:markdownLink.showInFileManager")
                }
                title={
                  navigator.userAgent.includes("Mac")
                    ? t("chat:markdownLink.showInFinder")
                    : t("chat:markdownLink.showInFileManager")
                }
                onClick={() => openExternal({ kind: "reveal" })}
              >
                <Folder size={13} aria-hidden="true" />
              </Button>
              {primaryEditor && (
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  aria-label={t("chat:markdownLink.openInEditor", { name: primaryEditor.name })}
                  title={t("chat:markdownLink.openInEditor", { name: primaryEditor.name })}
                  onClick={() => openExternal({ kind: "editor", editorId: primaryEditor.id })}
                >
                  <Code2 size={13} aria-hidden="true" />
                </Button>
              )}
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                aria-label={t("chat:markdownLink.systemDefaultApp")}
                title={t("chat:markdownLink.systemDefaultApp")}
                onClick={() => openExternal({ kind: "default" })}
              >
                <ExternalLink size={13} aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      </div>

      <FileFindBar
        open={findOpen && Boolean(readyPreview)}
        query={findQuery}
        matchCase={matchCase}
        activeIndex={activeMatchIndex}
        total={findResult.matches.length}
        truncated={findResult.truncated}
        focusRequestId={findFocusRequestId}
        onQueryChange={handleFindQueryChange}
        onToggleMatchCase={handleToggleMatchCase}
        onStep={handleStepMatch}
        onClose={closeFind}
      />

      {readyPreview?.truncated && (
        <div className="shrink-0 bg-warning-tint-50/85 px-3 py-1.5 text-[11px] font-medium tabular-nums text-warning-text-600">
          {t("inspector:fileViewer.truncated", { lines: readyPreview.totalLines })}
        </div>
      )}

      <div
        ref={viewportRef}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto bg-surface outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400/60"
      >
        {isInitialLoading ? (
          <output className="flex items-center justify-center gap-2 py-8 text-xs text-subtle">
            <Spinner size="xs" />
            <span>{t("inspector:fileViewer.loading")}</span>
          </output>
        ) : activeError ? (
          <div className="flex flex-col items-start gap-2.5 p-4">
            <Alert size="compact">{t("inspector:fileViewer.reason.unreadable")}</Alert>
            <Button variant="secondary" size="compact" onClick={() => onRefresh(active.key)}>
              <RotateCw size={12.5} aria-hidden="true" />
              {t("inspector:fileViewer.retry")}
            </Button>
          </div>
        ) : preview?.status === "unavailable" ? (
          <div className="flex flex-col items-start gap-2.5 p-4 text-xs text-subtle">
            <p role="status">{t(`inspector:fileViewer.reason.${preview.reason}`)}</p>
            {!cloud && preview.reason !== "missing" && preview.reason !== "cloud-unsupported" && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="compact"
                  onClick={() => openExternal({ kind: "reveal" })}
                >
                  <Folder size={13} aria-hidden="true" />
                  {navigator.userAgent.includes("Mac")
                    ? t("chat:markdownLink.showInFinder")
                    : t("chat:markdownLink.showInFileManager")}
                </Button>
                {preview.reason === "binary" && (
                  <Button
                    variant="secondary"
                    size="compact"
                    onClick={() => openExternal({ kind: "default" })}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    {t("chat:markdownLink.systemDefaultApp")}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : readyPreview ? (
          <div className="min-w-max py-2 font-mono text-[12px]/5 text-foreground">
            {lines.map((line, index) => {
              const lineNumber = index + 1;
              const isHighlighted =
                targetStart !== undefined &&
                targetEnd !== undefined &&
                lineNumber >= targetStart &&
                lineNumber <= targetEnd;
              const isActiveFindLine = findActive && lineNumber === activeMatchLineNumber;
              const lineTokens = tokens?.[index];
              return (
                <div
                  key={lineNumber}
                  ref={(node) => {
                    if (lineNumber === targetStart) targetLineRef.current = node;
                    if (isActiveFindLine) activeMatchLineRef.current = node;
                  }}
                  data-line={lineNumber}
                  data-highlighted-line={isHighlighted ? "true" : undefined}
                  data-find-active-line={isActiveFindLine ? "true" : undefined}
                  className={cn(
                    "flex items-start px-3 transition-colors duration-(--eta-duration-fast)",
                    isHighlighted
                      ? "bg-info-tint-100/65 shadow-[inset_2px_0_0_0_var(--color-info-border-500)]"
                      : isActiveFindLine
                        ? "bg-warning-tint-50/70"
                        : "hover:bg-contrast/[0.02]",
                  )}
                >
                  <span className="mr-4 inline-block w-10 shrink-0 select-none text-right tabular-nums text-muted">
                    {lineNumber}
                  </span>
                  <span data-file-line-content className="whitespace-pre">
                    {lineTokens
                      ? lineTokens.map((token, tokenIndex) => (
                          <span
                            key={tokenIndex}
                            style={{
                              color: token.color,
                              fontStyle:
                                token.fontStyle && token.fontStyle & 1 ? "italic" : undefined,
                            }}
                          >
                            {token.content}
                          </span>
                        ))
                      : line || " "}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
