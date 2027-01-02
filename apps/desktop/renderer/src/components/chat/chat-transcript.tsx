import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getTools, indexTools, toolsForMessage } from "@/agent/selectors";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { cn } from "@/lib/utils";
import { ChatMessage } from "./chat-message";
import type { MessageForkAction } from "./message-footer";
import { ChatMessageState } from "./chat-message-state";
import { getChatMessages, isActivityMessage, messageToolCallIds } from "./chat-messages";
import { foldActivity, sameActivityView, thinkingStep, type ActivityView } from "./activity-chains";
import { ChatNavigation } from "./chat-navigation";
import { getChatTurns } from "./chat-turns";
import {
  EMPTY_CHAT_FIND_RESULT,
  findTranscriptMatches,
  readSelectionQuery,
  reconcileActiveMatchIndex,
  shouldHandleChatFindShortcut,
  stepFindIndex,
  type ChatFindMatch,
} from "./chat-find";
import { applyChatFindHighlights, clearChatFindHighlights } from "./chat-find-highlights";
import { ChatFindBar } from "./chat-find-bar";
import {
  SCROLL_BOTTOM_HIDE_DISTANCE,
  nextScrollBottomVisibility,
  transcriptOutputFingerprint,
  viewportDistanceFromEnd,
} from "./chat-scroll-bottom";
import { ChatScrollBottomButton } from "./chat-scroll-bottom-button";
import { ChatSelectionToolbar } from "./chat-selection-toolbar";
import {
  ScrollAreaRoot,
  ScrollAreaViewport,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaFade,
} from "@/components/ui/scroll-area";

export function ChatTranscript({
  snapshot,
  submittedInputs,
  running,
  origins,
  fork,
  onQuote,
  active = true,
  findRequestId = 0,
  children,
}: {
  snapshot?: AgentSnapshot;
  submittedInputs?: readonly import("@/agent/submitted-inputs").SubmittedInput[];
  running: boolean;
  origins?: ReadonlyMap<string, string>;
  fork?: MessageForkAction;
  /** Inserts selected assistant text as a quote into the active composer. */
  onQuote?: (text: string) => void;
  active?: boolean;
  /** Bumped by external triggers (e.g. command palette) to open or focus Find. */
  findRequestId?: number;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const transcript = useMemo(
    () => getChatMessages(snapshot, submittedInputs),
    [snapshot, submittedInputs],
  );
  const entryMeta = useMemo(() => {
    const meta = new Map<string, { entryId?: number; durationMs?: number; completedAt?: number }>();
    let turnStart: number | undefined;
    for (const entry of transcript) {
      if (entry.message.role === "user") {
        turnStart =
          typeof entry.message.timestamp === "number" ? entry.message.timestamp : undefined;
        continue;
      }
      if (entry.message.role !== "assistant") continue;
      const match = /^(\d+):\d+$/.exec(entry.sourceId);
      const entryId = match ? Number.parseInt(match[1]!, 10) : undefined;
      const explicitDuration =
        "durationMs" in entry && typeof entry.durationMs === "number"
          ? entry.durationMs
          : undefined;
      const explicitCompletedAt =
        "completedAt" in entry && typeof entry.completedAt === "number"
          ? entry.completedAt
          : undefined;
      const completedAt =
        explicitCompletedAt ??
        (typeof entry.message.timestamp === "number" ? entry.message.timestamp : undefined);
      const derivedDuration =
        explicitDuration !== undefined
          ? explicitDuration
          : turnStart !== undefined && completedAt !== undefined && completedAt > turnStart
            ? completedAt - turnStart
            : undefined;
      meta.set(entry.id, {
        ...(entryId !== undefined && Number.isSafeInteger(entryId) && entryId > 0
          ? { entryId }
          : {}),
        ...(derivedDuration !== undefined ? { durationMs: derivedDuration } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
      });
    }
    return meta;
  }, [transcript]);
  const tools = useMemo(() => indexTools(snapshot ? getTools(snapshot) : []), [snapshot]);
  const expanded = useRef(new Set<string>());
  const [openChains, setOpenChains] = useState<ReadonlySet<string>>(() => new Set());
  // Folded steps leave the virtual list entirely, so a long chain stays cheap either way.
  const { entries: messages, views } = useMemo(
    () =>
      foldActivity(
        transcript,
        (entry) => toolsForMessage(tools, messageToolCallIds(entry.message)),
        {
          openChains,
          isExpanded: (id, step) =>
            expanded.current.has(`${id}:${step === thinkingStep ? step : `tool:${step}`}`),
        },
      ),
    [transcript, tools, openChains],
  );
  const turns = useMemo(() => getChatTurns(messages), [messages]);
  const turnIndices = useMemo(
    () => messages.flatMap((entry, index) => (entry.message.role === "user" ? [index] : [])),
    [messages],
  );
  const seen = useRef<Set<string> | undefined>(undefined);
  // Restored history has no entrance; a new row animates only on its first mount.
  // Messages without a snapshot can only be a new chat's first one, which does enter.
  if (!seen.current && (snapshot || transcript.length))
    seen.current = new Set(snapshot ? transcript.map((entry) => entry.id) : []);
  const started = useRef(false);
  const getItemKey = useCallback(
    // The tail key changes on append so the virtualizer recognizes new output after the last row.
    (index: number) => messages[index]?.id ?? `chat-footer:${messages.at(-1)?.id}`,
    [messages],
  );
  const virtualizer = useVirtualizer({
    count: messages.length ? messages.length + 1 : 0,
    getScrollElement: () => viewport.current,
    getItemKey,
    estimateSize: (index) => {
      const entry = messages[index];
      if (!entry) return 64;
      return isActivityMessage(entry.message) ? 32 : 120;
    },
    overscan: 6,
    anchorTo: "end",
    followOnAppend: true,
    scrollEndThreshold: 24,
    scrollPaddingStart: 24,
    useCachedMeasurements: !active,
  });
  const rows = virtualizer.getVirtualItems();
  useLayoutEffect(() => {
    if (!active || !messages.length || started.current) return;
    started.current = true;
    virtualizer.scrollToEnd();
  }, [active, messages.length, virtualizer]);
  useLayoutEffect(() => {
    for (const row of rows) {
      const entry = messages[row.index];
      if (entry) seen.current?.add(entry.id);
    }
  });
  const tail = messages.at(-1)?.id;
  const footer = useRef<HTMLDivElement>(null);
  // The footer keeps its element while its key follows the tail, so its indicator never restarts.
  useLayoutEffect(() => {
    if (tail) virtualizer.measureElement(footer.current);
  }, [tail, virtualizer]);
  const list = useRef<HTMLDivElement>(null);
  const settledTop = useRef(0);
  const lastTurn = turns.at(-1)?.id;
  const previousTurn = useRef(lastTurn);
  // Sending scrolls the history up in one step; glide it instead of cutting to the new position.
  useLayoutEffect(() => {
    const from = settledTop.current;
    settledTop.current = viewport.current?.scrollTop ?? 0;
    if (previousTurn.current === lastTurn) return;
    const first = previousTurn.current === undefined;
    previousTurn.current = lastTurn;
    if (first || !active) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // The new row is measured after this commit but before paint; only then is the shift final.
    requestAnimationFrame(() => {
      const element = viewport.current;
      const shift = (element?.scrollTop ?? 0) - from;
      if (!element || shift <= 0 || shift > element.clientHeight) return;
      list.current?.animate?.(
        [{ transform: `translateY(${shift}px)` }, { transform: "translateY(0)" }],
        { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    });
  });
  const toggled = useRef<{ id: string; top: number } | undefined>(undefined);
  const toggleChain = useCallback((id: string) => {
    const top = summaryTop(viewport.current, id);
    if (top !== undefined) toggled.current = { id, top };
    setOpenChains((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  // The clicked summary stays under the pointer, even when the list was following its end.
  useLayoutEffect(() => {
    const anchor = toggled.current;
    toggled.current = undefined;
    const top = anchor && summaryTop(viewport.current, anchor.id);
    if (!anchor || top === undefined || !viewport.current) return;
    viewport.current.scrollTop += top - anchor.top;
  }, [openChains]);
  const readingIndex = virtualizer.isAtEnd()
    ? messages.length - 1
    : (virtualizer.getVirtualItemForOffset((virtualizer.scrollOffset ?? 0) + 48)?.index ?? 0);
  // The measured list supplies positions; no full-transcript DOM queries on scroll.
  const turnIndex = findTurnIndex(turnIndices, readingIndex);
  const turnNavRef = useRef({ turns, turnIndices });
  turnNavRef.current = { turns, turnIndices };
  const navigate = useCallback(
    (id: string) => {
      const { turns: currentTurns, turnIndices: currentIndices } = turnNavRef.current;
      const index = currentTurns.findIndex((turn) => turn.id === id);
      const messageIndex = currentIndices[index];
      if (messageIndex !== undefined) virtualizer.scrollToIndex(messageIndex, { align: "start" });
    },
    [virtualizer],
  );
  const outputFingerprint = useMemo(() => transcriptOutputFingerprint(transcript), [transcript]);
  const outputFingerprintRef = useRef(outputFingerprint);
  outputFingerprintRef.current = outputFingerprint;
  const seenFingerprintRef = useRef(outputFingerprint);
  const [scrollBottom, setScrollBottom] = useState({ visible: false, hasNewOutput: false });
  const totalSize = virtualizer.getTotalSize();

  const updateScrollBottomFromViewport = useCallback(
    (element: HTMLElement | null) => {
      if (!active) return;
      const distanceFromEnd = viewportDistanceFromEnd(element);
      setScrollBottom((current) => {
        const nextVisible = nextScrollBottomVisibility({
          visible: current.visible,
          distanceFromEnd,
          hasMessages: messages.length > 0,
          settled: started.current,
        });
        if (!nextVisible) {
          seenFingerprintRef.current = outputFingerprintRef.current;
          return current.visible || current.hasNewOutput
            ? { visible: false, hasNewOutput: false }
            : current;
        }
        if (!current.visible) {
          seenFingerprintRef.current = outputFingerprintRef.current;
          return { visible: true, hasNewOutput: false };
        }
        return current;
      });
    },
    [active, messages.length],
  );

  useLayoutEffect(() => {
    if (!messages.length || !started.current) {
      seenFingerprintRef.current = outputFingerprint;
      setScrollBottom((current) =>
        current.visible || current.hasNewOutput ? { visible: false, hasNewOutput: false } : current,
      );
      return;
    }
    const distanceFromEnd = viewportDistanceFromEnd(viewport.current);
    setScrollBottom((current) => {
      if (!current.visible) {
        seenFingerprintRef.current = outputFingerprint;
        return current;
      }
      if (active && distanceFromEnd <= SCROLL_BOTTOM_HIDE_DISTANCE) {
        seenFingerprintRef.current = outputFingerprint;
        return { visible: false, hasNewOutput: false };
      }
      const hasNewOutput = outputFingerprint !== seenFingerprintRef.current;
      return current.hasNewOutput === hasNewOutput ? current : { visible: true, hasNewOutput };
    });
  }, [active, messages.length, outputFingerprint, totalSize]);

  const scrollToBottom = useCallback(() => {
    virtualizer.scrollToEnd();
    seenFingerprintRef.current = outputFingerprintRef.current;
    setScrollBottom((current) =>
      current.visible || current.hasNewOutput ? { visible: false, hasNewOutput: false } : current,
    );
  }, [virtualizer]);

  const focusViewport = useCallback(() => {
    viewport.current?.focus({ preventScroll: true });
  }, []);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findFocusRequest, setFindFocusRequest] = useState(0);
  const [findIndex, setFindIndex] = useState(-1);
  const [findNavVersion, setFindNavVersion] = useState(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const activeMatchRef = useRef<ChatFindMatch | undefined>(undefined);
  const findOwnerRef = useRef<symbol | null>(null);
  if (!findOwnerRef.current) findOwnerRef.current = Symbol("chat-find");
  const hasHighlightsRef = useRef(false);
  const pendingRangeScrollRef = useRef(0);
  const lastFindRequestRef = useRef(findRequestId);

  const findResult = useMemo(
    () =>
      findOpen && findQuery.trim()
        ? findTranscriptMatches(messages, findQuery)
        : EMPTY_CHAT_FIND_RESULT,
    [findOpen, findQuery, messages],
  );
  const effectiveFindIndex = useMemo(
    () => reconcileActiveMatchIndex(activeMatchRef.current, findResult.matches, findIndex),
    [findResult.matches, findIndex],
  );
  const activeFindMatch =
    effectiveFindIndex >= 0 ? findResult.matches[effectiveFindIndex] : undefined;
  activeMatchRef.current = activeFindMatch;

  const openFind = useCallback(() => {
    setFindOpen((alreadyOpen) => {
      if (!alreadyOpen && document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      }
      return true;
    });
    const selected = readSelectionQuery(viewport.current, window.getSelection?.() ?? null);
    if (selected) {
      activeMatchRef.current = undefined;
      setFindQuery(selected);
      setFindIndex(0);
      setFindNavVersion((version) => version + 1);
    }
    setFindFocusRequest((count) => count + 1);
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    if (hasHighlightsRef.current) {
      clearChatFindHighlights(findOwnerRef.current ?? undefined);
      hasHighlightsRef.current = false;
    }
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous?.isConnected) {
      previous.focus({ preventScroll: true });
    }
  }, []);

  const handleFindQueryChange = useCallback((nextQuery: string) => {
    activeMatchRef.current = undefined;
    setFindQuery(nextQuery);
    setFindIndex(nextQuery.trim() ? 0 : -1);
    setFindNavVersion((version) => version + 1);
  }, []);

  const stepFind = useCallback(
    (delta: 1 | -1) => {
      const total = findResult.matches.length;
      if (total <= 0) return;
      const next = stepFindIndex(effectiveFindIndex, total, delta);
      activeMatchRef.current = findResult.matches[next];
      setFindIndex(next);
      setFindNavVersion((version) => version + 1);
    },
    [effectiveFindIndex, findResult.matches],
  );

  useEffect(() => {
    if (findRequestId === lastFindRequestRef.current) return;
    lastFindRequestRef.current = findRequestId;
    if (active && findRequestId > 0) openFind();
  }, [active, findRequestId, openFind]);

  useEffect(() => {
    if (!active) return;
    const mac = navigator.userAgent.includes("Mac");
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shouldHandleChatFindShortcut(event, { mac, findOpen });
      if (!action) return;
      event.preventDefault();
      if (action === "open") openFind();
      else if (action === "next") stepFind(1);
      else if (action === "previous") stepFind(-1);
      else closeFind();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, findOpen, openFind, stepFind, closeFind]);

  // Scroll virtualized transcript to the matched row only when user changes query or steps.
  const activeFindMessageIndex = activeFindMatch?.messageIndex;
  useLayoutEffect(() => {
    if (!active || !findOpen || findNavVersion === 0 || activeFindMessageIndex === undefined)
      return;
    pendingRangeScrollRef.current = findNavVersion;
    virtualizer.scrollToIndex(activeFindMessageIndex, { align: "center" });
  }, [active, findOpen, findNavVersion, activeFindMessageIndex, virtualizer]);

  // Paint non-mutating CSS Custom Highlights across mounted rows and center tall-message hits.
  useLayoutEffect(() => {
    const owner = findOwnerRef.current ?? undefined;
    if (!active || !findOpen || !findQuery.trim()) {
      if (hasHighlightsRef.current) {
        clearChatFindHighlights(owner);
        hasHighlightsRef.current = false;
      }
      return;
    }
    const activeRange = applyChatFindHighlights({
      root: list.current,
      query: findQuery,
      activeMatch: activeFindMatch,
      owner,
    });
    hasHighlightsRef.current = true;
    if (
      activeRange &&
      pendingRangeScrollRef.current === findNavVersion &&
      viewport.current &&
      typeof activeRange.getBoundingClientRect === "function"
    ) {
      const rangeRect = activeRange.getBoundingClientRect();
      const viewRect = viewport.current.getBoundingClientRect();
      if (rangeRect.height > 0 && viewRect.height > 0) {
        if (rangeRect.top < viewRect.top + 48 || rangeRect.bottom > viewRect.bottom - 24) {
          const delta = rangeRect.top - viewRect.top - viewRect.height / 2 + rangeRect.height / 2;
          viewport.current.scrollTop = Math.max(0, viewport.current.scrollTop + delta);
        }
      }
      pendingRangeScrollRef.current = 0;
    }
  }, [active, findOpen, findQuery, activeFindMatch, findNavVersion, rows]);

  useEffect(
    () => () => {
      if (hasHighlightsRef.current) {
        clearChatFindHighlights(findOwnerRef.current ?? undefined);
        hasHighlightsRef.current = false;
      }
    },
    [],
  );

  const empty = !messages.length && !running;
  return (
    <ScrollAreaRoot className="flex-1">
      <ScrollAreaViewport
        ref={viewport}
        className="[overflow-anchor:none]"
        onScroll={(event) => {
          settledTop.current = event.currentTarget.scrollTop;
          updateScrollBottomFromViewport(event.currentTarget);
        }}
      >
        <ScrollAreaContent
          className={cn(
            // Clipped so entering content cannot extend the scroll range and lose the end.
            "overflow-clip px-5 min-[901px]:px-8",
            !messages.length && "pt-5 pb-10 min-[901px]:pt-6",
            empty && "flex min-h-full flex-col pb-3",
          )}
        >
          <div
            ref={list}
            className={cn(
              "relative mx-auto w-full max-w-[760px]",
              empty && "flex flex-1 flex-col gap-5",
            )}
            style={messages.length ? { height: totalSize } : undefined}
          >
            {rows.map((row) => {
              const entry = messages[row.index];
              const previous = messages[row.index - 1];
              const entryTools = entry
                ? toolsForMessage(tools, messageToolCallIds(entry.message))
                : [];
              const activity = entry && views.get(entry.id);
              const compact =
                activity?.startsWithActivity &&
                previous &&
                views.get(previous.id)?.endsWithActivity;
              const meta = entry ? entryMeta.get(entry.id) : undefined;
              const origin =
                entry && entry.message.role === "user" ? origins?.get(entry.sourceId) : undefined;
              return (
                <div
                  key={entry ? row.key : "chat-footer"}
                  ref={entry ? virtualizer.measureElement : footer}
                  data-index={row.index}
                  data-chat-message={entry?.id}
                  data-chat-turn={entry?.message.role === "user" ? entry.id : undefined}
                  className={cn(
                    "absolute top-0 left-0 w-full",
                    row.index === 0 ? "pt-5 min-[901px]:pt-6" : compact ? "pt-0.5" : "pt-5",
                    !entry && "pb-10",
                  )}
                  style={{ transform: `translateY(${row.start}px)` }}
                >
                  {entry ? (
                    <ChatTranscriptRow
                      id={entry.id}
                      expanded={expanded.current}
                      origin={origin}
                      message={entry.message}
                      tools={entryTools}
                      streaming={entry.streaming}
                      activity={activity}
                      onToggleChain={toggleChain}
                      entryId={meta?.entryId}
                      durationMs={meta?.durationMs}
                      completedAt={meta?.completedAt}
                      fork={fork}
                      animate={Boolean(seen.current && !seen.current.has(entry.id))}
                    />
                  ) : (
                    <div className="flex flex-col gap-5">{children}</div>
                  )}
                </div>
              );
            })}
            {!messages.length && children}
          </div>
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar />
      <ScrollAreaFade edge="top" />
      <ScrollAreaFade edge="bottom" />
      <ChatNavigation turns={turns} activeId={turns[turnIndex]?.id} onNavigate={navigate} />
      <ChatScrollBottomButton
        visible={active && scrollBottom.visible}
        hasNewOutput={scrollBottom.hasNewOutput}
        onScrollToBottom={scrollToBottom}
        onReturnFocus={focusViewport}
      />
      <ChatSelectionToolbar viewportRef={viewport} active={active} onQuote={onQuote} />
      <ChatFindBar
        open={findOpen}
        query={findQuery}
        activeIndex={effectiveFindIndex}
        total={findResult.matches.length}
        truncated={findResult.truncated}
        focusRequestId={findFocusRequest}
        onQueryChange={handleFindQueryChange}
        onStep={stepFind}
        onClose={closeFind}
      />
    </ScrollAreaRoot>
  );
}

interface ChatTranscriptRowProps {
  readonly id: string;
  readonly expanded: Set<string>;
  readonly origin?: string;
  readonly message: AgentSnapshot["transcript"][number]["message"];
  readonly tools: readonly SnapshotTool[];
  readonly streaming: boolean;
  readonly activity?: ActivityView;
  readonly onToggleChain: (id: string) => void;
  readonly entryId?: number;
  readonly durationMs?: number;
  readonly completedAt?: number;
  readonly fork?: MessageForkAction;
  readonly animate: boolean;
}

function sameTools(a: readonly SnapshotTool[], b: readonly SnapshotTool[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const ChatTranscriptRow = memo(
  function ChatTranscriptRow({
    id,
    expanded,
    origin,
    message,
    tools,
    streaming,
    activity,
    onToggleChain,
    entryId,
    durationMs,
    completedAt,
    fork,
    animate,
  }: ChatTranscriptRowProps) {
    const state = useMemo(() => ({ id, expanded }), [id, expanded]);
    return (
      <ChatMessageState value={state}>
        {origin && <p className="mb-1 text-right text-xs text-subtle">{origin}</p>}
        <ChatMessage
          message={message}
          tools={tools}
          streaming={streaming}
          activity={activity}
          onToggleChain={onToggleChain}
          entryId={entryId}
          durationMs={durationMs}
          completedAt={completedAt}
          fork={fork}
          animate={animate}
        />
      </ChatMessageState>
    );
  },
  (prev, next) =>
    prev.id === next.id &&
    prev.expanded === next.expanded &&
    prev.origin === next.origin &&
    prev.message === next.message &&
    prev.streaming === next.streaming &&
    prev.onToggleChain === next.onToggleChain &&
    prev.entryId === next.entryId &&
    prev.durationMs === next.durationMs &&
    prev.completedAt === next.completedAt &&
    prev.fork === next.fork &&
    prev.animate === next.animate &&
    sameTools(prev.tools, next.tools) &&
    sameActivityView(prev.activity, next.activity),
);

function summaryTop(viewport: HTMLElement | null, id: string) {
  return [...(viewport?.querySelectorAll<HTMLElement>("[data-activity-summary]") ?? [])]
    .find((element) => element.dataset.activitySummary === id)
    ?.getBoundingClientRect().top;
}

function findTurnIndex(indices: readonly number[], messageIndex: number) {
  let low = 0;
  let high = indices.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (indices[middle]! <= messageIndex) low = middle;
    else high = middle - 1;
  }
  return low;
}
