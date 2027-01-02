import { useResolvedTheme } from "@/appearance";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_VIRTUAL_FILE_METRICS,
  parsePatchFiles,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type SelectedLineRange,
} from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import {
  extractDiffExcerpt,
  formatDiffReviewSnippet,
  normalizeDiffSelection,
  type NormalizedDiffSelection,
} from "./diff-comments";
import { DiffCommentComposer } from "./diff-comment-composer";

export type DiffLayout = "unified" | "split";
const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_PATCH_LINES = 20_000;
const metrics = { ...DEFAULT_VIRTUAL_FILE_METRICS, paddingTop: 0 };
const EMPTY_ANNOTATIONS: DiffLineAnnotation<NormalizedDiffSelection>[] = [];

/** Only a selected, bounded patch reaches Pierre; no editor or historical file loader is installed. */
export const DiffPreview = memo(function DiffPreview({
  patch,
  layout,
  location,
  positions,
  filePath,
  onAddToChat,
}: {
  patch: string;
  layout: DiffLayout;
  location: string;
  positions: Map<string, number>;
  filePath?: string;
  /** Enables inline line comments/quotes sent directly into the active chat composer. */
  onAddToChat?: (snippet: string) => void;
}) {
  useTranslation();
  const theme = useResolvedTheme();
  const container = useRef<HTMLDivElement>(null);
  const restored = useRef<string | undefined>(undefined);
  const onAddToChatRef = useRef(onAddToChat);
  onAddToChatRef.current = onAddToChat;
  const commentsEnabled = Boolean(onAddToChat);
  const [draftRange, setDraftRange] = useState<NormalizedDiffSelection | null>(null);

  useEffect(() => {
    setDraftRange(null);
  }, [location, patch, commentsEnabled]);

  const parsed = useMemo(() => {
    if (patch.length > MAX_PATCH_BYTES || new TextEncoder().encode(patch).length > MAX_PATCH_BYTES)
      return "too-large" as const;
    if ((patch.match(/\n/g)?.length ?? 0) > MAX_PATCH_LINES) return "too-large" as const;
    try {
      const patches = parsePatchFiles(patch);
      if (patches.length !== 1 || patches[0]?.files.length !== 1) return "invalid" as const;
      return patches[0].files[0]!;
    } catch {
      return "invalid" as const;
    }
  }, [patch]);

  const handleGutterUtilityClick = useCallback((range: SelectedLineRange) => {
    if (!onAddToChatRef.current) return;
    setDraftRange(normalizeDiffSelection(range));
  }, []);

  const options = useMemo(
    () => ({
      diffStyle: layout,
      themeType: theme,
      preferredHighlighter: "shiki-js" as const,
      disableFileHeader: true,
      overflow: "scroll" as const,
      hunkSeparators: "line-info" as const,
      tokenizeMaxLineLength: 2000,
      tokenizeMaxLength: 200_000,
      maxLineDiffLength: 2000,
      ...(commentsEnabled
        ? {
            enableGutterUtility: true,
            enableLineSelection: true,
            onGutterUtilityClick: handleGutterUtilityClick,
          }
        : {}),
      unsafeCSS:
        ":host { --diffs-light-bg: var(--color-surface-soft); --diffs-dark-bg: var(--color-surface-soft); --diffs-font-size: 12px; --diffs-line-height: 20px; } [data-code] { padding-top: 0; }",
      onPostRender: () => {
        if (restored.current === location) return;
        const scroller = container.current?.firstElementChild;
        if (!(scroller instanceof HTMLElement)) return;
        scroller.scrollTop = positions.get(location) ?? 0;
        restored.current = location;
      },
    }),
    [commentsEnabled, handleGutterUtilityClick, layout, location, positions, theme],
  );

  const lineAnnotations = useMemo<DiffLineAnnotation<NormalizedDiffSelection>[] | undefined>(() => {
    if (!commentsEnabled) return undefined;
    if (!draftRange) return EMPTY_ANNOTATIONS;
    return [{ side: draftRange.side, lineNumber: draftRange.endLine, metadata: draftRange }];
  }, [commentsEnabled, draftRange]);

  const selectedLines = useMemo<SelectedLineRange | null | undefined>(() => {
    if (!commentsEnabled) return undefined;
    if (!draftRange) return null;
    return {
      start: draftRange.startLine,
      end: draftRange.endLine,
      side: draftRange.side,
      endSide: draftRange.side,
    };
  }, [commentsEnabled, draftRange]);

  const renderAnnotation = useCallback(
    (annotation: DiffLineAnnotation<NormalizedDiffSelection>, fileDiff: FileDiffMetadata) => {
      const selection = annotation.metadata;
      if (!selection) return null;
      const targetPath = filePath || fileDiff.name || fileDiff.prevName || "diff";
      const sendSnippet = (comment: string) => {
        const excerpt = extractDiffExcerpt(fileDiff, selection);
        const snippet = formatDiffReviewSnippet({
          path: targetPath,
          selection,
          excerpt,
          comment,
        });
        setDraftRange(null);
        onAddToChatRef.current?.(snippet);
      };
      return (
        <DiffCommentComposer
          key={`${selection.side}:${selection.startLine}-${selection.endLine}`}
          path={targetPath}
          selection={selection}
          onSubmit={sendSnippet}
          onQuote={() => sendSnippet("")}
          onCancel={() => setDraftRange(null)}
        />
      );
    },
    [filePath],
  );

  if (parsed === "too-large" || parsed === "invalid")
    return (
      <p role="status" className="p-3 text-xs text-subtle">
        {parsed === "too-large" ? t("diff:reason.too-large") : t("diff:invalidPatch")}
      </p>
    );
  if (parsed.hunks.length === 0)
    return (
      <p role="status" className="p-3 text-xs text-subtle">
        {t("diff:noDifference")}
      </p>
    );
  return (
    <div
      ref={container}
      role="region"
      aria-label={t("diff:preview")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onScrollCapture={(event) => {
        if (event.target !== container.current?.firstElementChild) return;
        const scroller = event.target;
        if (!(scroller instanceof HTMLElement)) return;
        if (!positions.has(location) && positions.size >= 100)
          positions.delete(positions.keys().next().value!);
        positions.set(location, scroller.scrollTop);
      }}
    >
      <Virtualizer
        className="min-h-0 min-w-0 flex-1 overflow-auto"
        // Pierre anchors its virtual rows; native anchoring fights spacer replacement on fast scrolls.
        style={{ overflowAnchor: "none" }}
        config={{ overscrollSize: 500 }}
      >
        <FileDiff
          fileDiff={parsed}
          options={options}
          metrics={metrics}
          lineAnnotations={lineAnnotations}
          selectedLines={selectedLines}
          renderAnnotation={commentsEnabled ? renderAnnotation : undefined}
          disableWorkerPool
        />
      </Virtualizer>
    </div>
  );
});
