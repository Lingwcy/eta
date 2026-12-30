import { LocalizedError, describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import type { InputMode } from "@eta/core/agent/protocol";
import {
  NATIVE_MEDIA_MAX_RAW_BYTES,
  isVideoMimeType,
  supportsNativeMedia,
  type ImageSource,
} from "@eta/core/images/types";
import {
  EXTERNAL_HARNESS_LABELS,
  isExternalHarnessProvider,
  type HarnessCommand,
} from "@eta/harness/types";
import type { SkillCatalog } from "@eta/core/skills/types";
import {
  MAX_COMPOSER_CONTEXT_ITEMS,
  serializeComposerPrompt,
  type AttachmentErrorReason,
  type ComposerContextItem,
  type PreparedAttachmentResult,
  type WorkspaceFileSearchItem,
  type WorkspaceFileSearchUnavailableReason,
} from "../../../../src/shared/composer-context.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ToastNotice } from "@/components/ui/toast";
import { ActionToolbar } from "./action-toolbar";
import { PromptTextarea } from "./prompt-textarea";
import { extractImagePaths } from "./image-paths";
import {
  detectComposerTrigger,
  parseMentionQuery,
  replaceTriggerRange,
  rewriteEmptyChineseSlash,
  type ComposerTrigger,
} from "./composer-triggers";
import { buildSlashCommands, filterSlashCommands, type SlashCommandItem } from "./slash-commands";
import { ComposerAutocomplete, type AutocompleteRow } from "./composer-autocomplete";
import { ComposerAttachments, type ComposerAttachmentItem } from "./composer-attachments";
import type { CompositeInputProps } from "./types";

const MAX_READER_BYTES = 32 * 1024 * 1024;
const LARGE_PASTE_CHAR_LIMIT = 4000;
const LARGE_PASTE_LINE_LIMIT = 60;
const MAX_DIFF_PATCH_FILES = 8;
const MAX_DIFF_TOTAL_CHARS = 48 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?)$/i;
const VIDEO_EXT_RE = /\.mp4$/i;

type AutocompleteEntry =
  | { readonly kind: "slash"; readonly command: SlashCommandItem; readonly row: AutocompleteRow }
  | { readonly kind: "mention-diff"; readonly row: AutocompleteRow }
  | { readonly kind: "mention-terminal"; readonly row: AutocompleteRow }
  | {
      readonly kind: "mention-file";
      readonly item: WorkspaceFileSearchItem;
      readonly line?: number;
      readonly endLine?: number;
      readonly row: AutocompleteRow;
    };

function pathBaseName(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, "");
  if (!cleaned) return filePath;
  return cleaned.split(/[\\/]/).at(-1) || filePath;
}

function parentDirDetail(filePath: string): string | undefined {
  const cleaned = filePath.replace(/[\\/]+$/, "");
  const slash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  if (slash <= 0) return undefined;
  return cleaned.slice(0, slash);
}

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/\/+$/, "");
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

function attachmentErrorMessage(reason: AttachmentErrorReason, message?: string): Message {
  if (message?.trim()) return message;
  switch (reason) {
    case "missing":
      return localizedMessage("errors:attachment.missing");
    case "too-large":
      return localizedMessage("errors:attachment.tooLarge");
    case "unsupported-binary":
      return localizedMessage("errors:attachment.unsupportedBinary");
    case "pdf-no-text":
      return localizedMessage("errors:attachment.pdfNoText");
    case "unreadable":
      return localizedMessage("errors:attachment.unreadable");
  }
}

function formatLineMeta(line?: number, endLine?: number): string | undefined {
  if (!line) return undefined;
  return endLine && endLine > line ? `L${line}-${endLine}` : `L${line}`;
}

function applyLineSelection(content: string, line?: number, endLine?: number): string {
  if (!line) return content;
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length === 0) return content;
  const start = Math.max(1, Math.min(line, lines.length));
  if (endLine && endLine >= start) {
    const end = Math.min(endLine, lines.length);
    const slice = lines
      .slice(start - 1, end)
      .map((text, idx) => `${start + idx}: ${text}`)
      .join("\n");
    return `Lines ${start}-${end}:\n${slice}`;
  }
  const windowStart = Math.max(1, start - 20);
  const windowEnd = Math.min(lines.length, start + 40);
  const slice = lines
    .slice(windowStart - 1, windowEnd)
    .map((text, idx) => `${windowStart + idx}: ${text}`)
    .join("\n");
  return `Focused around line ${start} (showing lines ${windowStart}-${windowEnd}):\n${slice}`;
}

function matchesQuickQuery(query: string, keywords: readonly string[]): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  return keywords.some((keyword) => keyword.toLocaleLowerCase().includes(normalized));
}

function matchesFinderPlainText(plainText: string, paths: readonly string[]): boolean {
  const trimmed = plainText.trim();
  if (!trimmed) return true;
  const lines = trimmed
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== paths.length) return false;
  return lines.every((line, index) => {
    const full = paths[index] ?? "";
    return line === pathBaseName(full) || line === full;
  });
}

function removeTriggerWithSpacing(
  value: string,
  trigger: { readonly start: number; readonly end: number },
): { readonly value: string; readonly caret: number } {
  const before = value.slice(0, trigger.start);
  const after = value.slice(trigger.end);
  const consumeTrailingSpace = after.startsWith(" ") && (before.length === 0 || /\s$/.test(before));
  return replaceTriggerRange(
    value,
    { start: trigger.start, end: trigger.end + (consumeTrailingSpace ? 1 : 0) },
    "",
  );
}

function toAttachmentFromPrepared(
  id: string,
  result: Extract<PreparedAttachmentResult, { status: "ready" }>,
  options?: {
    dedupeKey?: string;
    source?: ImageSource;
    rawPath?: string;
    line?: number;
    endLine?: number;
  },
): ComposerAttachmentItem {
  if (result.kind === "image" || result.kind === "video") {
    return {
      id,
      dedupeKey: options?.dedupeKey,
      kind: result.kind,
      status: "ready",
      label: result.name,
      rawPath: options?.rawPath,
      ...(result.kind === "video" ? { meta: formatByteSize(result.size) } : {}),
      image: result.attachment,
      source: options?.source,
    };
  }
  if (result.kind === "text") {
    const lineMeta = formatLineMeta(options?.line, options?.endLine);
    const meta = lineMeta ?? t("chat:composerAttachments.lines", { count: result.totalLines });
    const displayPath = result.displayPath ?? result.path ?? options?.rawPath;
    const content = applyLineSelection(result.content, options?.line, options?.endLine);
    const kind = options?.line || displayPath ? "file" : "text";
    const context: ComposerContextItem = {
      kind,
      label: result.name,
      ...(displayPath ? { path: displayPath } : {}),
      ...(meta ? { meta } : {}),
      content,
    };
    return {
      id,
      dedupeKey: options?.dedupeKey,
      kind,
      status: "ready",
      label: result.name,
      path: displayPath,
      rawPath: result.path ?? options?.rawPath,
      line: options?.line,
      endLine: options?.endLine,
      meta,
      context,
    };
  }
  if (result.kind === "pdf") {
    const meta = t("chat:composerAttachments.pages", { count: result.pages });
    const displayPath = result.displayPath ?? result.path ?? options?.rawPath;
    const context: ComposerContextItem = {
      kind: "pdf",
      label: result.name,
      ...(displayPath ? { path: displayPath } : {}),
      meta,
      content: result.content,
    };
    return {
      id,
      dedupeKey: options?.dedupeKey,
      kind: "pdf",
      status: "ready",
      label: result.name,
      path: displayPath,
      rawPath: result.path ?? options?.rawPath,
      meta,
      context,
    };
  }
  if (result.kind === "folder") {
    const meta = t("chat:composerAttachments.entries", { count: result.entryCount });
    const context: ComposerContextItem = {
      kind: "folder",
      label: result.name,
      path: result.displayPath,
      meta,
      content: result.tree,
    };
    return {
      id,
      dedupeKey: options?.dedupeKey,
      kind: "folder",
      status: "ready",
      label: result.name,
      path: result.displayPath,
      rawPath: result.path,
      meta,
      context,
    };
  }
  const meta = formatByteSize(result.size);
  const context: ComposerContextItem = {
    kind: "file-ref",
    label: result.name,
    path: result.displayPath,
    meta,
  };
  return {
    id,
    dedupeKey: options?.dedupeKey,
    kind: "file-ref",
    status: "ready",
    label: result.name,
    path: result.displayPath,
    rawPath: result.path,
    meta,
    context,
  };
}

export function CompositeInput({
  value,
  defaultValue = "",
  onChange,
  onSubmit,
  placeholder = t("chat:compositeInput.placeholder"),
  disabled = false,
  submitDisabled = false,
  isRunning = false,
  allowSubmitWhileRunning = false,
  inputQueueSupported = false,
  className,
  cwd,
  workspaceId,
  threadId,
  openFiles,
  diffAvailable = false,
  onOpenDiff,
  onToggleTerminal,
  readActiveTerminalOutput,
  onCompact,
  onNewChat,
  onOpenSkills,
  onOpenFile,
  ...toolbar
}: CompositeInputProps) {
  useTranslation();
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [submitting, setSubmitting] = useState(false);
  /** The message now shows in the chat; the draft is kept until admission in case it is refused. */
  const [handedOver, setHandedOver] = useState(false);
  const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<Message>();
  const [dragging, setDragging] = useState(false);

  const text = value ?? internalValue;
  const [caret, setCaret] = useState(text.length);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectionSource, setSelectionSource] = useState<"keyboard" | "pointer">("keyboard");

  const [skillsCatalog, setSkillsCatalog] = useState<SkillCatalog | undefined>();
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [agentCommands, setAgentCommands] = useState<
    { agent: string; commands: readonly HarnessCommand[] } | undefined
  >();
  const [agentCommandsLoading, setAgentCommandsLoading] = useState(false);
  const [searchItems, setSearchItems] = useState<readonly WorkspaceFileSearchItem[]>([]);
  const [searchUnavailable, setSearchUnavailable] = useState<
    WorkspaceFileSearchUnavailableReason | undefined
  >();
  const [searchLoading, setSearchLoading] = useState(false);
  const [terminalSnapshot, setTerminalSnapshot] = useState("");

  const picker = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  const liveAttachments = useRef(new Set<string>());
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const sending = useRef(false);
  const shiftHeldRef = useRef(false);
  const searchRequestIdRef = useRef(0);
  const readActiveTerminalOutputRef = useRef(readActiveTerminalOutput);
  readActiveTerminalOutputRef.current = readActiveTerminalOutput;
  const latestText = useRef(text);
  latestText.current = text;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      liveAttachments.current.clear();
    };
  }, []);

  const setText = useCallback(
    (next: string) => {
      latestText.current = next;
      if (value === undefined) setInternalValue(next);
      onChange?.(next);
    },
    [value, onChange],
  );

  const restoreCaret = useCallback((nextCaret: number, focus = false) => {
    setCaret(nextCaret);
    queueMicrotask(() => {
      const el = textareaRef.current;
      if (!el || !mounted.current) return;
      if (focus) el.focus();
      if (document.activeElement === el) {
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  }, []);

  const pending = attachments.some((item) => item.status === "loading");
  const failed = attachments.some((item) => item.status === "error");
  const blocked = disabled || (isRunning && !allowSubmitWhileRunning);
  const locked = blocked || submitting;

  const nativeMediaSupported = supportsNativeMedia(toolbar.model?.provider);
  const prepareImage = useCallback(
    (source: ImageSource) =>
      window.eta.prepareImage(source, cwd, toolbar.model?.provider, toolbar.model?.id),
    [cwd, toolbar.model?.provider, toolbar.model?.id],
  );

  const trigger: ComposerTrigger | null = useMemo(
    () => (locked || handedOver ? null : detectComposerTrigger(text, caret)),
    [locked, handedOver, text, caret],
  );
  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}` : null;
  const menuOpen = trigger !== null && dismissedTriggerKey !== triggerKey;

  useEffect(() => {
    if (!triggerKey) setDismissedTriggerKey(null);
  }, [triggerKey]);

  // Reset keyboard highlight whenever trigger kind or query changes.
  useEffect(() => {
    setActiveIndex(0);
    setSelectionSource("keyboard");
  }, [trigger?.kind, trigger?.query]);

  // Load skills once per slash menu open.
  useEffect(() => {
    if (!menuOpen || trigger?.kind !== "slash") return;
    if (typeof window.eta?.skills !== "function") return;
    let cancelled = false;
    setSkillsLoading(true);
    void window.eta
      .skills(cwd, workspaceId ?? undefined)
      .then((catalog) => {
        if (!cancelled && mounted.current) setSkillsCatalog(catalog);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled && mounted.current) setSkillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [menuOpen, trigger?.kind, cwd, workspaceId]);

  // A local agent runs its own commands; ask for them when the menu opens.
  const agentId = toolbar.model?.provider;
  const localAgent = agentId && isExternalHarnessProvider(agentId) ? agentId : undefined;
  useEffect(() => {
    if (!menuOpen || trigger?.kind !== "slash" || !localAgent) return;
    if (typeof window.eta?.agentCommands !== "function") return;
    let cancelled = false;
    setAgentCommandsLoading(true);
    void window.eta
      .agentCommands(localAgent)
      .then((commands) => {
        if (!cancelled) setAgentCommands({ agent: localAgent, commands });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAgentCommandsLoading(false);
      });
    return () => {
      cancelled = true;
      setAgentCommandsLoading(false);
    };
  }, [menuOpen, trigger?.kind, localAgent]);

  // Snapshot active terminal buffer once per @ mention trigger open.
  useEffect(() => {
    if (!menuOpen || trigger?.kind !== "mention") return;
    setTerminalSnapshot(readActiveTerminalOutputRef.current?.() ?? "");
  }, [menuOpen, trigger?.kind, triggerKey]);

  const parsedMention = useMemo(
    () => (trigger?.kind === "mention" ? parseMentionQuery(trigger.query) : undefined),
    [trigger],
  );

  // Debounced workspace file search with monotonic request ID (drop stale results).
  useEffect(() => {
    if (!menuOpen || trigger?.kind !== "mention") {
      setSearchLoading(false);
      return;
    }
    if (typeof window.eta?.searchWorkspaceFiles !== "function") {
      setSearchItems([]);
      setSearchUnavailable(undefined);
      setSearchLoading(false);
      return;
    }
    const requestId = ++searchRequestIdRef.current;
    setSearchLoading(true);
    const query = parsedMention?.pathQuery ?? "";
    const timer = window.setTimeout(() => {
      void window.eta.searchWorkspaceFiles!({
        workspaceId: workspaceId ?? undefined,
        threadId: threadId ?? undefined,
        query,
        includeDirs: true,
        limit: 40,
      })
        .then((result) => {
          if (!mounted.current || searchRequestIdRef.current !== requestId) return;
          if (result.status === "ready") {
            setSearchItems(result.items);
            setSearchUnavailable(undefined);
          } else {
            setSearchItems([]);
            setSearchUnavailable(result.reason);
          }
          setSearchLoading(false);
        })
        .catch(() => {
          if (!mounted.current || searchRequestIdRef.current !== requestId) return;
          setSearchLoading(false);
        });
    }, 80);
    return () => {
      window.clearTimeout(timer);
    };
  }, [menuOpen, trigger?.kind, parsedMention?.pathQuery, workspaceId, threadId]);

  const autocompleteEntries = useMemo<AutocompleteEntry[]>(() => {
    if (!menuOpen || !trigger) return [];
    if (trigger.kind === "slash") {
      const commands = buildSlashCommands({
        threadId,
        isRunning,
        diffAvailable,
        hasCompact: Boolean(onCompact),
        hasNewChat: Boolean(onNewChat),
        hasTerminal: Boolean(onToggleTerminal),
        hasDiff: Boolean(onOpenDiff),
        hasSkills: Boolean(onOpenSkills),
        hasStop: Boolean(toolbar.onStop),
        agentCommands: agentCommands?.agent === localAgent ? agentCommands?.commands : undefined,
        skills: skillsCatalog?.skills,
      });
      const filtered = filterSlashCommands(commands, trigger.query);
      return filtered.map((command) => ({
        kind: "slash",
        command,
        row: {
          id: command.id,
          section:
            command.section === "skills"
              ? t("chat:composerAutocomplete.skills")
              : command.section === "agent"
                ? t("chat:composerAutocomplete.agentCommands", {
                    agent: localAgent ? EXTERNAL_HARNESS_LABELS[localAgent] : "",
                  })
                : t("chat:composerAutocomplete.commands"),
          label: `/${command.command}`,
          detail: command.description,
          icon:
            command.section === "skills"
              ? { kind: "skill" }
              : command.section === "agent"
                ? { kind: "agent" }
                : { kind: "command", id: command.builtinId! },
          disabled: command.disabled,
        },
      }));
    }

    const entries: AutocompleteEntry[] = [];
    const pathQuery = parsedMention?.pathQuery ?? "";
    const line = parsedMention?.line;
    const endLine = parsedMention?.endLine;
    const lineBadge = line ? (endLine ? `:${line}-${endLine}` : `:${line}`) : undefined;
    const contextSection = t("chat:composerAutocomplete.context");
    const filesSection = t("chat:composerAutocomplete.filesAndFolders");

    if (
      diffAvailable &&
      matchesQuickQuery(pathQuery, [
        "diff",
        "git",
        "changes",
        "差异",
        t("chat:composerAutocomplete.diffDescription"),
      ])
    ) {
      entries.push({
        kind: "mention-diff",
        row: {
          id: "mention:diff",
          section: contextSection,
          label: t("chat:composerAutocomplete.diffLabel"),
          detail: t("chat:composerAutocomplete.diffDescription"),
          icon: { kind: "diff" },
        },
      });
    }

    if (
      terminalSnapshot.trim().length > 0 &&
      matchesQuickQuery(pathQuery, [
        "terminal",
        "term",
        "shell",
        "终端",
        t("chat:composerAutocomplete.terminalDescription"),
      ])
    ) {
      entries.push({
        kind: "mention-terminal",
        row: {
          id: "mention:terminal",
          section: contextSection,
          label: t("chat:composerAutocomplete.terminalLabel"),
          detail: t("chat:composerAutocomplete.terminalDescription"),
          icon: { kind: "terminal" },
        },
      });
    }

    const boostedPaths = new Set<string>();
    if (openFiles && openFiles.length > 0) {
      const normalizedQuery = pathQuery.trim().toLocaleLowerCase();
      for (const openFile of openFiles) {
        if (
          normalizedQuery &&
          !openFile.name.toLocaleLowerCase().includes(normalizedQuery) &&
          !openFile.path.toLocaleLowerCase().includes(normalizedQuery)
        ) {
          continue;
        }
        const key = normalizePathKey(openFile.path);
        if (boostedPaths.has(key)) continue;
        boostedPaths.add(key);
        entries.push({
          kind: "mention-file",
          item: { path: openFile.path, name: openFile.name, kind: "file" },
          line,
          endLine,
          row: {
            id: `mention:open:${key}`,
            section: contextSection,
            label: openFile.name,
            badge: lineBadge ?? t("chat:composerAutocomplete.openFileTag"),
            detail: parentDirDetail(openFile.path),
            icon: { kind: "file", name: openFile.name },
          },
        });
      }
    }

    for (const item of searchItems) {
      const key = normalizePathKey(item.path);
      if (item.kind === "file" && boostedPaths.has(key)) continue;
      entries.push({
        kind: "mention-file",
        item,
        line: item.kind === "file" ? line : undefined,
        endLine: item.kind === "file" ? endLine : undefined,
        row: {
          id: `mention:${item.kind}:${key}`,
          section: filesSection,
          label: item.kind === "dir" ? `${item.name}/` : item.name,
          badge: item.kind === "file" ? lineBadge : undefined,
          detail: parentDirDetail(item.path),
          icon: item.kind === "dir" ? { kind: "folder" } : { kind: "file", name: item.name },
          modified: item.modified,
        },
      });
    }

    return entries;
  }, [
    menuOpen,
    trigger,
    threadId,
    isRunning,
    diffAvailable,
    onCompact,
    onNewChat,
    onToggleTerminal,
    onOpenDiff,
    onOpenSkills,
    toolbar.onStop,
    skillsCatalog,
    agentCommands,
    localAgent,
    parsedMention,
    terminalSnapshot,
    openFiles,
    searchItems,
  ]);

  const checkContextCapacity = useCallback((): boolean => {
    const contextCount = attachmentsRef.current.filter(
      (item) => item.kind !== "image" && item.kind !== "video" && item.status !== "error",
    ).length;
    if (contextCount >= MAX_COMPOSER_CONTEXT_ITEMS) {
      setAttachmentError(
        localizedMessage("chat:compositeInput.tooManyContextItems", {
          count: MAX_COMPOSER_CONTEXT_ITEMS,
        }),
      );
      return false;
    }
    return true;
  }, []);

  const addPaths = useCallback(
    async (
      paths: readonly {
        readonly path: string;
        readonly fallbackKind?: "file" | "dir";
        readonly line?: number;
        readonly endLine?: number;
      }[],
    ) => {
      if (locked || paths.length === 0) return;
      setAttachmentError(undefined);

      const hasPrepareAttachment = typeof window.eta?.prepareAttachment === "function";
      const queued: Array<{
        id: string;
        dedupeKey: string;
        path: string;
        name: string;
        fallbackKind: "file" | "dir";
        line?: number;
        endLine?: number;
      }> = [];

      const existingKeys = new Set(
        attachmentsRef.current
          .filter((item) => item.status !== "error" && item.dedupeKey)
          .map((item) => item.dedupeKey!),
      );
      let projectedContextCount = attachmentsRef.current.filter(
        (item) => item.kind !== "image" && item.kind !== "video" && item.status !== "error",
      ).length;

      for (const entry of paths) {
        const normalized = normalizePathKey(entry.path);
        const lineSuffix = entry.line
          ? `:${entry.line}${entry.endLine ? `-${entry.endLine}` : ""}`
          : "";
        const dedupeKey = `${entry.fallbackKind === "dir" ? "folder" : "file"}:${normalized}${lineSuffix}`;
        if (existingKeys.has(dedupeKey)) continue;

        const isImage = entry.fallbackKind !== "dir" && IMAGE_EXT_RE.test(entry.path);
        const isVideo =
          nativeMediaSupported && entry.fallbackKind !== "dir" && VIDEO_EXT_RE.test(entry.path);
        if (!isImage && !isVideo) {
          if (projectedContextCount >= MAX_COMPOSER_CONTEXT_ITEMS) {
            setAttachmentError(
              localizedMessage("chat:compositeInput.tooManyContextItems", {
                count: MAX_COMPOSER_CONTEXT_ITEMS,
              }),
            );
            break;
          }
          projectedContextCount += 1;
        }
        existingKeys.add(dedupeKey);
        const id = crypto.randomUUID();
        liveAttachments.current.add(id);
        queued.push({
          id,
          dedupeKey,
          path: entry.path,
          name: pathBaseName(entry.path),
          fallbackKind: entry.fallbackKind ?? "file",
          line: entry.line,
          endLine: entry.endLine,
        });
      }

      if (queued.length === 0) return;

      setAttachments((items) => [
        ...items,
        ...queued.map<ComposerAttachmentItem>((entry) => ({
          id: entry.id,
          dedupeKey: entry.dedupeKey,
          kind:
            entry.fallbackKind === "dir"
              ? "folder"
              : IMAGE_EXT_RE.test(entry.path)
                ? "image"
                : nativeMediaSupported && VIDEO_EXT_RE.test(entry.path)
                  ? "video"
                  : "file",
          status: "loading",
          label: entry.name,
          path: entry.path,
          rawPath: entry.path,
          line: entry.line,
          endLine: entry.endLine,
        })),
      ]);

      for (const entry of queued) {
        if (!mounted.current) return;
        const current = () => mounted.current && liveAttachments.current.has(entry.id);
        if (!current()) continue;

        try {
          if (hasPrepareAttachment) {
            const prepared = await window.eta.prepareAttachment!({
              source: { path: entry.path },
              workspaceId: workspaceId ?? undefined,
              cwd,
              provider: toolbar.model?.provider,
              modelId: toolbar.model?.id,
            });
            if (!current()) continue;
            if (prepared.status === "error") {
              const message = attachmentErrorMessage(prepared.reason, prepared.message);
              setAttachmentError(message);
              setAttachments((items) =>
                items.map((item) =>
                  item.id === entry.id ? { ...item, status: "error", error: message } : item,
                ),
              );
              continue;
            }
            const resolved = toAttachmentFromPrepared(entry.id, prepared, {
              dedupeKey: entry.dedupeKey,
              source:
                prepared.kind === "image" || prepared.kind === "video"
                  ? { path: entry.path }
                  : undefined,
              rawPath: entry.path,
              line: entry.line,
              endLine: entry.endLine,
            });
            setAttachments((items) =>
              items.map((item) => (item.id === entry.id ? resolved : item)),
            );
            continue;
          }

          if (
            entry.fallbackKind !== "dir" &&
            (IMAGE_EXT_RE.test(entry.path) ||
              (nativeMediaSupported && VIDEO_EXT_RE.test(entry.path)))
          ) {
            const source: ImageSource = { path: entry.path };
            const image = await prepareImage(source);
            if (!current()) continue;
            setAttachments((items) =>
              items.map((item) =>
                item.id === entry.id
                  ? {
                      ...item,
                      kind: isVideoMimeType(image.mimeType) ? "video" : "image",
                      status: "ready",
                      image,
                      source,
                    }
                  : item,
              ),
            );
            continue;
          }

          const lineMeta = formatLineMeta(entry.line, entry.endLine);
          const kind = entry.fallbackKind === "dir" ? "folder" : "file";
          const context: ComposerContextItem = {
            kind,
            label: entry.name,
            path: entry.path,
            ...(lineMeta ? { meta: lineMeta } : {}),
          };
          setAttachments((items) =>
            items.map((item) =>
              item.id === entry.id
                ? {
                    ...item,
                    kind,
                    status: "ready",
                    meta: lineMeta,
                    context,
                  }
                : item,
            ),
          );
        } catch (error) {
          if (current()) {
            const message = describeError(
              error,
              localizedMessage("chat:compositeInput.attachmentProcessingFailed"),
            );
            setAttachmentError(message);
            setAttachments((items) =>
              items.map((item) =>
                item.id === entry.id ? { ...item, status: "error", error: message } : item,
              ),
            );
          }
        }
      }
    },
    [
      locked,
      workspaceId,
      cwd,
      toolbar.model?.provider,
      toolbar.model?.id,
      nativeMediaSupported,
      prepareImage,
    ],
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      if (locked || files.length === 0) return;
      setAttachmentError(undefined);
      const hasPrepareAttachment = typeof window.eta?.prepareAttachment === "function";

      const existingKeys = new Set(
        attachmentsRef.current
          .filter((item) => item.status !== "error" && item.dedupeKey)
          .map((item) => item.dedupeKey!),
      );
      const queued: Array<{
        file: File;
        localPath: string | null;
        dedupeKey?: string;
        isImage: boolean;
        isVideo: boolean;
        id: string;
      }> = [];
      for (const file of files) {
        const localPath = window.eta?.getPathForFile?.(file) ?? null;
        const dedupeKey = localPath ? `file:${normalizePathKey(localPath)}` : undefined;
        if (dedupeKey && existingKeys.has(dedupeKey)) continue;
        if (dedupeKey) existingKeys.add(dedupeKey);
        const isImage = file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
        const isVideo =
          nativeMediaSupported && (file.type === "video/mp4" || VIDEO_EXT_RE.test(file.name));
        queued.push({
          file,
          localPath,
          dedupeKey,
          isImage,
          isVideo,
          id: crypto.randomUUID(),
        });
      }
      if (queued.length === 0) return;

      for (const { id } of queued) liveAttachments.current.add(id);

      setAttachments((items) => [
        ...items,
        ...queued.map<ComposerAttachmentItem>(
          ({ file, localPath, dedupeKey, isImage, isVideo, id }) => ({
            id,
            dedupeKey,
            kind: isImage ? "image" : isVideo ? "video" : "file",
            status: "loading",
            label:
              file.name ||
              (localPath ? pathBaseName(localPath) : t("chat:compositeInput.pastedImage")),
            path: localPath ?? undefined,
            rawPath: localPath ?? undefined,
          }),
        ),
      ]);

      for (const { file, localPath, isImage, isVideo, id } of queued) {
        if (!mounted.current) return;
        // Each selection gets a fresh ID; removal invalidates its queued and in-flight work.
        const current = () => mounted.current && liveAttachments.current.has(id);
        if (!current()) continue;

        if (!hasPrepareAttachment && !isImage && !isVideo) {
          const message = localizedMessage("chat:compositeInput.onlyImageAttachmentsAreSupported");
          setAttachmentError(message);
          setAttachments((items) =>
            items.map((item) =>
              item.id === id ? { ...item, status: "error", error: message } : item,
            ),
          );
          continue;
        }

        try {
          if (localPath && hasPrepareAttachment) {
            const prepared = await window.eta.prepareAttachment!({
              source: { path: localPath },
              workspaceId: workspaceId ?? undefined,
              cwd,
              provider: toolbar.model?.provider,
              modelId: toolbar.model?.id,
            });
            if (!current()) continue;
            if (prepared.status === "error") {
              const message = attachmentErrorMessage(prepared.reason, prepared.message);
              setAttachmentError(message);
              setAttachments((items) =>
                items.map((item) =>
                  item.id === id ? { ...item, status: "error", error: message } : item,
                ),
              );
              continue;
            }
            const resolved = toAttachmentFromPrepared(id, prepared, {
              dedupeKey: `file:${normalizePathKey(localPath)}`,
              source:
                prepared.kind === "image" || prepared.kind === "video"
                  ? { path: localPath }
                  : undefined,
              rawPath: localPath,
            });
            setAttachments((items) => items.map((item) => (item.id === id ? resolved : item)));
            continue;
          }

          if (isVideo && file.size > NATIVE_MEDIA_MAX_RAW_BYTES) {
            throw new LocalizedError("errors:attachment.tooLarge");
          }

          if (file.size > MAX_READER_BYTES) {
            throw new LocalizedError(
              isImage
                ? "chat:compositeInput.theImageFileExceeds32Mib"
                : "chat:compositeInput.theFileExceeds32Mib",
            );
          }

          const readErrorKey = isImage
            ? "chat:compositeInput.cannotReadTheImage"
            : "chat:compositeInput.cannotReadTheFile";
          const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              typeof reader.result === "string"
                ? resolve(reader.result.split(",")[1] ?? "")
                : reject(new LocalizedError(readErrorKey));
            reader.onerror = () => reject(new LocalizedError(readErrorKey));
            reader.readAsDataURL(file);
          });
          if (!current()) continue;

          if (hasPrepareAttachment) {
            const name =
              file.name ||
              (isImage
                ? t("chat:compositeInput.pastedImagePng")
                : t("chat:composerAttachments.pastedTextName"));
            const prepared = await window.eta.prepareAttachment!({
              source: {
                data,
                name,
                ...(file.type ? { mimeType: file.type } : {}),
              },
              workspaceId: workspaceId ?? undefined,
              cwd,
              provider: toolbar.model?.provider,
              modelId: toolbar.model?.id,
            });
            if (!current()) continue;
            if (prepared.status === "error") {
              const message = attachmentErrorMessage(prepared.reason, prepared.message);
              setAttachmentError(message);
              setAttachments((items) =>
                items.map((item) =>
                  item.id === id ? { ...item, status: "error", error: message } : item,
                ),
              );
              continue;
            }
            const resolved = toAttachmentFromPrepared(id, prepared, {
              source:
                prepared.kind === "image" || prepared.kind === "video" ? { data, name } : undefined,
            });
            setAttachments((items) => items.map((item) => (item.id === id ? resolved : item)));
            continue;
          }

          const source = { data, name: file.name || t("chat:compositeInput.pastedImagePng") };
          const image = await prepareImage(source);
          if (current()) {
            setAttachments((items) =>
              items.map((item) =>
                item.id === id
                  ? {
                      ...item,
                      kind: isVideoMimeType(image.mimeType) ? "video" : "image",
                      status: "ready",
                      image,
                      source,
                    }
                  : item,
              ),
            );
          }
        } catch (error) {
          if (current()) {
            const message = describeError(
              error,
              localizedMessage(
                isImage
                  ? "chat:compositeInput.imageProcessingFailed"
                  : "chat:compositeInput.attachmentProcessingFailed",
              ),
            );
            setAttachmentError(message);
            setAttachments((items) =>
              items.map((item) =>
                item.id === id ? { ...item, status: "error", error: message } : item,
              ),
            );
          }
        }
      }
    },
    [
      locked,
      workspaceId,
      cwd,
      toolbar.model?.provider,
      toolbar.model?.id,
      nativeMediaSupported,
      prepareImage,
    ],
  );

  const attachDiffContext = useCallback(async () => {
    if (locked || !workspaceId) return;
    if (
      attachmentsRef.current.some((item) => item.dedupeKey === "diff" && item.status !== "error")
    ) {
      return;
    }
    if (!checkContextCapacity()) return;

    setAttachmentError(undefined);
    const id = crypto.randomUUID();
    liveAttachments.current.add(id);
    setAttachments((items) => [
      ...items,
      {
        id,
        dedupeKey: "diff",
        kind: "diff",
        status: "loading",
        label: t("chat:composerAutocomplete.diffLabel"),
      },
    ]);

    const current = () => mounted.current && liveAttachments.current.has(id);
    try {
      const changes = await window.eta.workspaceChanges({ workspaceId, scope: "all" });
      if (!current()) return;
      if (changes.status !== "ready" || changes.files.length === 0) {
        const message = localizedMessage("chat:compositeInput.noDiffChanges");
        setAttachmentError(message);
        liveAttachments.current.delete(id);
        setAttachments((items) => items.filter((item) => item.id !== id));
        return;
      }

      const summaryLines = changes.files.map(
        (file) => `- [${file.kind}] ${file.oldPath ? `${file.oldPath} -> ` : ""}${file.path}`,
      );
      const patchBlocks: string[] = [];
      let totalChars = 0;

      if (typeof window.eta.workspaceFileDiff === "function") {
        for (const file of changes.files.slice(0, MAX_DIFF_PATCH_FILES)) {
          if (!current() || totalChars >= MAX_DIFF_TOTAL_CHARS) break;
          try {
            const diff = await window.eta.workspaceFileDiff({
              workspaceId,
              scope: "all",
              entryId: file.id,
              expectedRevision: changes.revision,
            });
            if (diff.status === "ready" && diff.patch.trim()) {
              const remaining = MAX_DIFF_TOTAL_CHARS - totalChars;
              const patch =
                diff.patch.length > remaining
                  ? `${diff.patch.slice(0, remaining)}\n... [truncated]`
                  : diff.patch;
              patchBlocks.push(patch);
              totalChars += patch.length;
            }
          } catch {
            // Skip individual unavailable diffs while retaining the overall file summary.
          }
        }
      }

      if (!current()) return;
      const content =
        patchBlocks.length > 0
          ? `Changed files (${changes.files.length}):\n${summaryLines.join("\n")}\n\n${patchBlocks.join("\n\n")}`
          : `Changed files (${changes.files.length}):\n${summaryLines.join("\n")}`;
      const meta = t("chat:composerAttachments.files", { count: changes.files.length });
      const label = t("chat:composerAutocomplete.diffLabel");
      const context: ComposerContextItem = {
        kind: "diff",
        label,
        meta,
        content,
      };
      setAttachments((items) =>
        items.map((item) => (item.id === id ? { ...item, status: "ready", meta, context } : item)),
      );
    } catch (error) {
      if (current()) {
        const message = describeError(
          error,
          localizedMessage("chat:compositeInput.attachmentProcessingFailed"),
        );
        setAttachmentError(message);
        setAttachments((items) =>
          items.map((item) =>
            item.id === id ? { ...item, status: "error", error: message } : item,
          ),
        );
      }
    }
  }, [locked, workspaceId, checkContextCapacity]);

  const attachTerminalContext = useCallback(() => {
    if (locked) return;
    const output = (readActiveTerminalOutput?.() ?? terminalSnapshot).trimEnd();
    if (!output.trim()) {
      setAttachmentError(localizedMessage("chat:compositeInput.noTerminalOutput"));
      return;
    }
    setAttachmentError(undefined);
    const lines = output.replace(/\r\n?/g, "\n").split("\n").length;
    const meta = t("chat:composerAttachments.lines", { count: lines });
    const label = t("chat:composerAutocomplete.terminalLabel");
    const context: ComposerContextItem = {
      kind: "terminal",
      label,
      meta,
      content: output,
    };
    const existing = attachmentsRef.current.find(
      (item) => item.dedupeKey === "terminal" && item.status !== "error",
    );
    if (existing) {
      setAttachments((items) =>
        items.map((item) =>
          item.id === existing.id ? { ...item, status: "ready", meta, context } : item,
        ),
      );
      return;
    }
    if (!checkContextCapacity()) return;
    const id = crypto.randomUUID();
    liveAttachments.current.add(id);
    setAttachments((items) => [
      ...items,
      {
        id,
        dedupeKey: "terminal",
        kind: "terminal",
        status: "ready",
        label,
        meta,
        context,
      },
    ]);
  }, [locked, readActiveTerminalOutput, terminalSnapshot, checkContextCapacity]);

  const attachPastedText = useCallback(
    (pasted: string) => {
      if (locked || !checkContextCapacity()) return;
      setAttachmentError(undefined);
      const lineCount = pasted.split(/\r\n|\r|\n/).length;
      const bytes = new Blob([pasted]).size;
      const meta = t("chat:composerAttachments.linesAndSize", {
        lines: lineCount,
        size: formatByteSize(bytes),
      });
      const existingCount = attachmentsRef.current.filter((item) => item.kind === "pasted").length;
      const baseLabel = t("chat:composerAttachments.pastedTextName");
      const label =
        existingCount === 0
          ? baseLabel
          : baseLabel.replace(/(\.[^.]+)$/, `-${existingCount + 1}$1`);
      const id = crypto.randomUUID();
      liveAttachments.current.add(id);
      const context: ComposerContextItem = {
        kind: "pasted",
        label,
        meta,
        content: pasted,
      };
      setAttachments((items) => [
        ...items,
        {
          id,
          kind: "pasted",
          status: "ready",
          label,
          meta,
          context,
        },
      ]);
    },
    [locked, checkContextCapacity],
  );

  const selectAutocompleteEntry = useCallback(
    (index: number, options?: { viaTab?: boolean }) => {
      if (!trigger) return;
      const entry = autocompleteEntries[index];
      if (!entry || entry.row.disabled) return;

      if (entry.kind === "slash") {
        const { command } = entry;
        if (command.section === "skills" && command.skillName) {
          const replaced = replaceTriggerRange(text, trigger, `$${command.skillName} `);
          setText(replaced.value);
          restoreCaret(replaced.caret, true);
          return;
        }

        if (command.section === "agent") {
          // The agent reads it from the message, usually followed by a request.
          const replaced = replaceTriggerRange(text, trigger, `/${command.command} `);
          setText(replaced.value);
          restoreCaret(replaced.caret, true);
          return;
        }

        const replaced = removeTriggerWithSpacing(text, trigger);
        const nextValue = replaced.value.trim() ? replaced.value : "";
        setText(nextValue);
        restoreCaret(nextValue ? replaced.caret : 0, true);

        switch (command.builtinId) {
          case "clear":
            setText("");
            restoreCaret(0, true);
            liveAttachments.current.clear();
            setAttachments([]);
            setAttachmentError(undefined);
            break;
          case "compact":
            void Promise.resolve(onCompact?.()).catch((error: unknown) => {
              if (mounted.current) {
                setAttachmentError(
                  describeError(error, localizedMessage("chat:compositeInput.compactFailed")),
                );
              }
            });
            break;
          case "new":
            onNewChat?.();
            break;
          case "terminal":
            onToggleTerminal?.();
            break;
          case "diff":
            onOpenDiff?.();
            break;
          case "skills":
            onOpenSkills?.();
            break;
          case "stop":
            toolbar.onStop?.();
            break;
        }
        return;
      }

      if (entry.kind === "mention-file" && entry.item.kind === "dir" && options?.viaTab) {
        const dirPath = entry.item.path.endsWith("/") ? entry.item.path : `${entry.item.path}/`;
        const replaced = replaceTriggerRange(text, trigger, `@${dirPath}`);
        setText(replaced.value);
        restoreCaret(replaced.caret, true);
        return;
      }

      const replaced = removeTriggerWithSpacing(text, trigger);
      setText(replaced.value);
      restoreCaret(replaced.caret, true);

      if (entry.kind === "mention-diff") {
        void attachDiffContext();
      } else if (entry.kind === "mention-terminal") {
        attachTerminalContext();
      } else if (entry.kind === "mention-file") {
        void addPaths([
          {
            path: entry.item.path,
            fallbackKind: entry.item.kind,
            line: entry.line,
            endLine: entry.endLine,
          },
        ]);
      }
    },
    [
      trigger,
      autocompleteEntries,
      text,
      setText,
      restoreCaret,
      onCompact,
      onNewChat,
      onToggleTerminal,
      onOpenDiff,
      onOpenSkills,
      toolbar.onStop,
      attachDiffContext,
      attachTerminalContext,
      addPaths,
    ],
  );

  const handleBeforeKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    shiftHeldRef.current = event.shiftKey;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (!menuOpen) return false;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (autocompleteEntries.length > 0) {
        setSelectionSource("keyboard");
        setActiveIndex((current) => (current + 1) % autocompleteEntries.length);
      }
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (autocompleteEntries.length > 0) {
        setSelectionSource("keyboard");
        setActiveIndex(
          (current) => (current - 1 + autocompleteEntries.length) % autocompleteEntries.length,
        );
      }
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedTriggerKey(triggerKey);
      return true;
    }
    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      autocompleteEntries.length > 0
    ) {
      event.preventDefault();
      const clamped = Math.max(0, Math.min(activeIndex, autocompleteEntries.length - 1));
      selectAutocompleteEntry(clamped, { viaTab: true });
      return true;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      autocompleteEntries.length > 0
    ) {
      event.preventDefault();
      const clamped = Math.max(0, Math.min(activeIndex, autocompleteEntries.length - 1));
      selectAutocompleteEntry(clamped, { viaTab: false });
      return true;
    }
    return false;
  };

  const handleTextChange = (nextValue: string) => {
    const rewritten = rewriteEmptyChineseSlash(text, nextValue);
    setDismissedTriggerKey(null);
    setText(rewritten);
    if (rewritten !== nextValue) {
      restoreCaret(rewritten.length);
    }
  };

  const handleAttachClick = () => {
    if (locked) return;
    if (typeof window.eta?.chooseFiles === "function") {
      void window.eta
        .chooseFiles({ cwd, multiple: true })
        .then((paths) => {
          if (mounted.current && paths.length > 0) {
            void addPaths(paths.map((path) => ({ path })));
          }
        })
        .catch(() => {});
      return;
    }
    picker.current?.click();
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (locked) return;
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard.files ?? []);
    const plainText =
      typeof clipboard.getData === "function" ? clipboard.getData("text/plain") : "";
    const hasPlainText = plainText.trim().length > 0;

    // Guard the Word/Keynote rich-copy trap: when non-empty plain text accompanies
    // pathless image/* entries, let normal text paste run instead of dropping the text.
    const allPathlessImages =
      files.length > 0 &&
      files.every((file) => {
        const osPath = window.eta?.getPathForFile?.(file);
        return !osPath && file.type.startsWith("image/");
      });

    if (files.length > 0 && !(hasPlainText && allPathlessImages)) {
      event.preventDefault();
      void addFiles(files);
      return;
    }

    const shiftHeld =
      shiftHeldRef.current || Boolean((event as unknown as { shiftKey?: boolean }).shiftKey);
    const lineCount = plainText.split(/\r\n|\r|\n/).length;
    if (
      hasPlainText &&
      !shiftHeld &&
      (plainText.length > LARGE_PASTE_CHAR_LIMIT || lineCount > LARGE_PASTE_LINE_LIMIT)
    ) {
      event.preventDefault();
      attachPastedText(plainText);
      return;
    }

    if (
      files.length === 0 &&
      typeof window.eta?.readClipboardFiles === "function" &&
      plainText.length <= 2000
    ) {
      const beforeText = latestText.current;
      const el = textareaRef.current;
      const selStart = el?.selectionStart ?? beforeText.length;
      const selEnd = el?.selectionEnd ?? beforeText.length;
      void window.eta
        .readClipboardFiles()
        .then((paths) => {
          if (!mounted.current || paths.length === 0) return;
          if (!matchesFinderPlainText(plainText, paths)) return;
          if (hasPlainText) {
            const expectedAfter = `${beforeText.slice(0, selStart)}${plainText}${beforeText.slice(selEnd)}`;
            if (latestText.current === expectedAfter) {
              setText(beforeText);
              restoreCaret(selStart);
            }
          }
          void addPaths(paths.map((path) => ({ path })));
        })
        .catch(() => {});
    }
  };

  const hasReadyAttachments = attachments.some(
    (item) => item.status === "ready" && (item.image || item.context),
  );

  const handleSubmit = async (mode?: InputMode) => {
    if (
      (!text.trim() && !hasReadyAttachments) ||
      locked ||
      sending.current ||
      pending ||
      failed ||
      submitDisabled ||
      !onSubmit
    ) {
      return;
    }
    sending.current = true;
    setSubmitting(true);
    setAttachmentError(undefined);
    try {
      const { prompt: promptWithoutInlineImages, paths } = extractImagePaths(text, {
        allowVideo: nativeMediaSupported,
      });
      const imageItems = attachments.filter(
        (item) => (item.kind === "image" || item.kind === "video") && item.status === "ready",
      );
      const contextItems = attachments.flatMap((item) =>
        item.kind !== "image" && item.kind !== "video" && item.status === "ready" && item.context
          ? [item.context]
          : [],
      );

      if (
        !nativeMediaSupported &&
        imageItems.some((item) => item.kind === "video" || isVideoMimeType(item.image?.mimeType))
      ) {
        throw new LocalizedError("chat:compositeInput.thisModelDoesNotSupportVideoAttachments");
      }

      const attachedImagePaths = new Set<string>();
      for (const item of imageItems) {
        if (item.rawPath) attachedImagePaths.add(normalizePathKey(item.rawPath));
        if (item.path) attachedImagePaths.add(normalizePathKey(item.path));
        if (item.source && "path" in item.source) {
          attachedImagePaths.add(normalizePathKey(item.source.path));
        }
      }

      const images = await Promise.all(
        imageItems.flatMap((item) =>
          item.source && typeof window.eta?.prepareImage === "function"
            ? [prepareImage(item.source)]
            : item.image
              ? [Promise.resolve(item.image)]
              : [],
        ),
      );
      const seenInline = new Set<string>();
      for (const path of paths) {
        const key = normalizePathKey(path);
        if (attachedImagePaths.has(key) || seenInline.has(key)) continue;
        seenInline.add(key);
        images.push(await prepareImage({ path }));
      }

      const maxPerMessage = toolbar.model?.inputLimits?.images?.maxPerMessage;
      if (maxPerMessage && images.length > maxPerMessage) {
        throw new LocalizedError("chat:compositeInput.thisModelSupportsUpToImagesPer", {
          count: maxPerMessage,
        });
      }

      const serializedPrompt =
        contextItems.length > 0
          ? serializeComposerPrompt(promptWithoutInlineImages, contextItems)
          : promptWithoutInlineImages;

      setHandedOver(true);
      if (inputQueueSupported) {
        await onSubmit(
          serializedPrompt,
          images.length ? images : undefined,
          mode ?? (isRunning ? "steer" : "reject"),
        );
      } else {
        await onSubmit(serializedPrompt, images.length ? images : undefined);
      }
      if (!mounted.current) return;
      if (latestText.current === text) setText("");
      liveAttachments.current.clear();
      setAttachments([]);
    } catch (error) {
      if (mounted.current) {
        setAttachmentError(
          describeError(error, localizedMessage("chat:compositeInput.cannotSendTheMessage")),
        );
      }
    } finally {
      sending.current = false;
      if (mounted.current) {
        setSubmitting(false);
        setHandedOver(false);
      }
    }
  };

  const autocompleteRows = useMemo(
    () => autocompleteEntries.map((entry) => entry.row),
    [autocompleteEntries],
  );

  const autocompleteEmptyMessage =
    trigger?.kind === "slash"
      ? t("chat:composerAutocomplete.noMatchingCommands")
      : searchUnavailable === "missing"
        ? t("chat:composerAutocomplete.workspaceUnavailableMissing")
        : searchUnavailable === "cloud-unsupported"
          ? t("chat:composerAutocomplete.workspaceUnavailableCloud")
          : searchUnavailable === "ssh-unsupported"
            ? t("chat:composerAutocomplete.workspaceUnavailableSsh")
            : t("chat:composerAutocomplete.noMatchingFiles");

  return (
    <div
      onPaste={handlePaste}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files") && !locked) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        void addFiles(Array.from(event.dataTransfer.files));
      }}
      className={cn(
        "@container/composer relative z-10 flex w-full min-w-0 flex-col gap-2 rounded-[18px] border border-contrast/10 bg-raised px-4 pt-3.5 pb-2.5 shadow-raised transition-[border-color] duration-(--eta-duration-fast) focus-within:border-contrast/20 motion-reduce:transition-none",
        dragging && "ring-2 ring-focus-ring-400",
        className,
      )}
    >
      {menuOpen && trigger && (
        <ComposerAutocomplete
          ariaLabel={
            trigger.kind === "slash"
              ? t("chat:composerAutocomplete.slashCommandsLabel")
              : t("chat:composerAutocomplete.mentionsLabel")
          }
          rows={autocompleteRows}
          activeIndex={activeIndex}
          selectionSource={selectionSource}
          loading={
            trigger.kind === "slash"
              ? (skillsLoading || agentCommandsLoading) && autocompleteRows.length === 0
              : searchLoading
          }
          emptyMessage={autocompleteEmptyMessage}
          onHover={(index) => {
            setSelectionSource("pointer");
            setActiveIndex(index);
          }}
          onSelect={(index) => selectAutocompleteEntry(index)}
        />
      )}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void addFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      {attachments.length > 0 && !handedOver && (
        <ComposerAttachments
          items={attachments}
          disabled={locked}
          onOpenFile={onOpenFile}
          onRemove={(id) => {
            liveAttachments.current.delete(id);
            setAttachments((items) => items.filter((item) => item.id !== id));
            setAttachmentError(undefined);
          }}
        />
      )}
      <ToastNotice
        message={attachmentError}
        title={localizedMessage("chat:compositeInput.theAttachmentCouldNotBeAdded")}
      />
      <PromptTextarea
        textareaRef={textareaRef}
        value={handedOver ? "" : text}
        onChange={handleTextChange}
        onCaretChange={setCaret}
        onBeforeKeyDown={handleBeforeKeyDown}
        onKeyUp={(event) => {
          shiftHeldRef.current = event.shiftKey;
        }}
        onBlur={() => {
          shiftHeldRef.current = false;
        }}
        onSubmit={(mode) => {
          void handleSubmit(mode);
        }}
        allowFollowUp={inputQueueSupported}
        placeholder={placeholder}
        // Disabling the focused field would drop the caret on every send.
        disabled={blocked && !submitting}
        readOnly={submitting}
      />
      <ActionToolbar
        {...toolbar}
        onAttach={handleAttachClick}
        disabled={disabled || submitting}
        isRunning={isRunning}
        allowSubmitWhileRunning={allowSubmitWhileRunning}
        hasContent={!handedOver && (Boolean(text.trim()) || attachments.length > 0)}
        onSubmit={() => {
          void handleSubmit();
        }}
        canSubmit={
          !submitDisabled &&
          Boolean(onSubmit) &&
          (Boolean(text.trim()) || hasReadyAttachments) &&
          !pending &&
          !failed
        }
      />
    </div>
  );
}
