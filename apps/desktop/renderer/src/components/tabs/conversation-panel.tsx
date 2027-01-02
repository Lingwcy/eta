import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ScheduleMessages } from "@/components/schedules/schedule-tool-notice";
import { ScheduleRunNotice } from "@/components/schedules/schedule-run-notice";
import type { SchedulesController } from "@/agent/use-schedules";
import { scheduleTime } from "@/components/schedules/format";
import { SubagentConversation } from "@/components/subagents/subagent-conversation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationTab } from "@/agent/desktop-tabs";
import type { DesktopLibraryController } from "@/agent/use-desktop-library";
import type { DesktopTabController } from "@/agent/use-desktop-tabs";
import { useDesktopController } from "@/agent/use-desktop-controller";
import { forkConversation } from "@/agent/fork-thread";
import type { MessageForkAction } from "@/components/chat/message-footer";
import { threadProjectId } from "@eta/core/shared/thread-project";
import { ThinkingSlot } from "@/components/agent-thinking/thinking-slot";
import { CompositeInput, type ComposerOpenFile } from "@/components/input";
import { ComposerContext } from "@/components/input/composer-context";
import { parseComposerPrompt } from "../../../../src/shared/composer-context.ts";
import { ChatTranscript } from "@/components/chat/chat-transcript";
import { appendQuoteToDraft, focusComposerTextarea } from "@/components/chat/chat-quote";
import { ChatWelcome } from "@/components/chat/chat-welcome";
import { RecoveryNotice } from "@/components/chat/recovery-notice";
import { ToastNotice, ToastScope } from "@/components/ui/toast";
import { ThreadLoading } from "@/components/chat/thread-loading";
import { SkillPicker } from "@/components/input/skill-picker";
import { cn } from "@/lib/utils";
import { SeasonLedge, SeasonSky } from "@/components/season/season-scene";
import { resolveSeason } from "@/components/season/season";
import { QuestionNotice } from "@/components/chat/question-notice";
import { ApprovalNotice } from "@/components/chat/approval-notice";

export function ConversationPanel({
  tab,
  desktop,
  schedules,
  navigation,
  active,
  version,
  onPreview,
  selectedSubagent,
  onRoot,
  openFiles,
  diffAvailable,
  onOpenDiff,
  onToggleTerminal,
  findRequestId,
  readActiveTerminalOutput,
  onOpenFile,
}: {
  tab: ConversationTab;
  desktop: DesktopLibraryController;
  schedules: SchedulesController;
  navigation: DesktopTabController;
  active: boolean;
  version: number;
  onPreview: (id: string, text: string) => void;
  selectedSubagent?: string;
  onRoot: () => void;
  openFiles?: readonly ComposerOpenFile[];
  diffAvailable?: boolean;
  onOpenDiff?: () => void;
  onToggleTerminal?: () => void;
  findRequestId?: number;
  readActiveTerminalOutput?: () => string;
  onOpenFile?: (request: { path: string; line?: number; endLine?: number }) => void;
}) {
  const { i18n } = useTranslation();
  const view = useDesktopController(tab, desktop, navigation, active, version);
  const [visitedChildren, setVisitedChildren] = useState<ReadonlySet<string>>(new Set());
  const [childDrafts, setChildDrafts] = useState<Record<string, string>>({});
  const messages = view.transcript.snapshot?.transcript;
  const running = view.transcript.running;
  useEffect(() => {
    if (running || !messages) return;
    const last = messages.findLast((entry) => entry.message.role === "user");
    const content = last?.message.content;
    const raw =
      typeof content === "string"
        ? content
        : content?.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    if (!raw) return;
    const parsed = parseComposerPrompt(raw);
    const preview = parsed.text.trim() || parsed.contexts.map((item) => item.label).join(", ");
    if (preview) onPreview(tab.id, preview.slice(0, 600));
  }, [messages, running, onPreview, tab.id]);
  const origins = useMemo(
    () =>
      new Map(
        schedules.snapshot.snapshots.flatMap(({ data }) =>
          (data.messageOrigins ?? data.occurrences ?? [])
            .filter((run) => run.threadId === tab.threadId && run.inputEntryId)
            .map(
              (run) =>
                [
                  run.inputEntryId!,
                  t("navigation:conversationPanel.scheduledTaskScheduledFor", {
                    name: run.name,
                    value2: scheduleTime(run.scheduledAt),
                  }),
                ] as const,
            ),
        ),
      ),
    [schedules.snapshot, tab.threadId, i18n.language],
  );
  const scheduleMessages = useMemo(
    () => ({ threadId: tab.threadId ?? undefined, controller: schedules }),
    [schedules, tab.threadId],
  );
  const activeThread = desktop.library?.threads.find((thread) => thread.id === tab.threadId);
  const activeWorkspaceId = activeThread?.workspaceId ?? tab.workspaceId ?? undefined;
  const activeProjectId =
    activeThread && desktop.library
      ? (threadProjectId(activeThread, desktop.library) ?? undefined)
      : undefined;
  const forkAction = useMemo<MessageForkAction | undefined>(() => {
    if (!tab.threadId || typeof window.eta?.forkThread !== "function") return undefined;
    const threadId = tab.threadId;
    return {
      workspaceId: activeWorkspaceId,
      projectId: activeProjectId,
      isSsh: Boolean(activeThread?.ssh),
      disabled: desktop.busy,
      onFork: (mode, atEntryId) =>
        forkConversation({
          threadId,
          atEntryId,
          mode,
          workspaceId: activeWorkspaceId,
          projectId: activeProjectId,
          desktop,
          onOpenThread: (id, workspaceId) => navigation.tabs.openThread(id, workspaceId),
        }),
    };
  }, [
    tab.threadId,
    activeWorkspaceId,
    activeProjectId,
    activeThread?.ssh,
    desktop,
    navigation.tabs,
  ]);
  const season = resolveSeason(desktop.library?.settings.seasonalTheme, desktop.library !== null);
  const child = view.transcript.snapshot?.subagents?.find(
    (child) => child.path === selectedSubagent,
  );
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const composerValueRef = useRef(view.composer.value);
  composerValueRef.current = view.composer.value;
  const composerOnChangeRef = useRef(view.composer.onChange);
  composerOnChangeRef.current = view.composer.onChange;
  const mainActiveRef = useRef(active && !child);
  mainActiveRef.current = active && !child;
  const quoteFocusFrameRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (quoteFocusFrameRef.current !== null) {
        cancelAnimationFrame(quoteFocusFrameRef.current);
      }
    },
    [],
  );
  const handleQuote = useCallback((selectedText: string) => {
    const nextDraft = appendQuoteToDraft(composerValueRef.current, selectedText);
    if (nextDraft === composerValueRef.current) return;
    composerOnChangeRef.current(nextDraft);
    if (quoteFocusFrameRef.current !== null) {
      cancelAnimationFrame(quoteFocusFrameRef.current);
    }
    quoteFocusFrameRef.current = requestAnimationFrame(() => {
      quoteFocusFrameRef.current = null;
      if (!mainActiveRef.current) return;
      focusComposerTextarea(composerWrapRef.current);
    });
  }, []);
  const childKey = `${tab.threadId}:${child?.path}`;
  useEffect(() => {
    if (!child) return;
    setVisitedChildren((current) =>
      current.has(childKey) ? current : new Set([...current, childKey]),
    );
  }, [child, childKey]);
  return (
    <ToastScope active={active}>
      <ToastNotice message={view.failure} active={active} onRetry={view.loading?.onRetry} />
      {tab.threadId &&
        view.transcript.snapshot?.subagents
          ?.filter(
            (candidate) =>
              candidate.path === child?.path ||
              visitedChildren.has(`${tab.threadId}:${candidate.path}`),
          )
          .map((candidate) => {
            const key = `${tab.threadId}:${candidate.path}`;
            const visible = child?.path === candidate.path;
            return (
              <div key={key} className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <SubagentConversation
                  threadId={tab.threadId!}
                  library={desktop.library}
                  child={candidate}
                  draft={childDrafts[key] ?? ""}
                  onDraft={(draft) => setChildDrafts((current) => ({ ...current, [key]: draft }))}
                  active={active && visible}
                  findRequestId={active && visible ? findRequestId : 0}
                  blocked={Boolean(
                    view.transcript.snapshot?.recoveryRequired ||
                    view.transcript.snapshot?.blockedReason,
                  )}
                  onBack={onRoot}
                />
              </div>
            );
          })}
      <div className={child ? "hidden" : "contents"}>
        {season && <SeasonSky season={season} calm={!view.welcome} active={active && !child} />}
        <ScheduleMessages value={scheduleMessages}>
          <ChatTranscript
            key={view.viewKey}
            {...view.transcript}
            origins={origins}
            fork={forkAction}
            onQuote={view.composer.disabled ? undefined : handleQuote}
            active={active && !child}
            findRequestId={active && !child ? findRequestId : 0}
          >
            {view.welcome && <ChatWelcome {...view.welcome} />}
            {view.loading && <ThreadLoading {...view.loading} />}
            {view.recovery && <RecoveryNotice {...view.recovery} />}
            {view.stopped && (
              <output className="text-xs text-subtle">
                {t("navigation:conversationPanel.generationStopped")}
              </output>
            )}
            <ThinkingSlot
              thinking={
                view.thinking && {
                  ...view.thinking,
                  variant: desktop.library?.settings.agentThinkingVariant ?? "wave",
                  active: active && !child,
                }
              }
            />
          </ChatTranscript>
        </ScheduleMessages>
        <div className="w-full shrink-0 px-4 pb-4 min-[901px]:px-8">
          <div ref={composerWrapRef} className="mx-auto w-full max-w-[794px]">
            <ScheduleRunNotice threadId={tab.threadId} controller={schedules} />
            {/* An approval or a question needs an undistracted look. */}
            {season && !view.approval.requests.length && !view.question.requests.length && (
              <SeasonLedge season={season} calm={!view.welcome} cheering={running} />
            )}
            {view.composerContext && <ComposerContext {...view.composerContext} />}
            {/* One card at a time; a hidden question keeps what was typed until the approval is done. */}
            {(view.approval.requests.length > 0 || !view.question.requests.length) && (
              <ApprovalNotice {...view.approval} />
            )}
            <div className={view.approval.requests.length ? "hidden" : "contents"}>
              <QuestionNotice {...view.question} />
            </div>
            {/* Thread binding can precede admission; keep the submitting composer's draft alive. */}
            <CompositeInput
              key={tab.id}
              {...view.composer}
              workspaceId={
                desktop.library?.threads.find((thread) => thread.id === tab.threadId)
                  ?.workspaceId ??
                tab.workspaceId ??
                undefined
              }
              threadId={tab.threadId}
              openFiles={openFiles}
              diffAvailable={diffAvailable}
              onOpenDiff={onOpenDiff}
              onToggleTerminal={onToggleTerminal}
              readActiveTerminalOutput={readActiveTerminalOutput}
              onCompact={() => {
                if (!tab.threadId) return;
                return desktop.act(async () => {
                  await window.eta.compact(tab.threadId!);
                });
              }}
              onNewChat={() => navigation.tabs.newConversation()}
              onOpenSkills={() =>
                navigation.tabs.openSettings(view.composer.cloud ? "bot" : "skills")
              }
              onOpenFile={onOpenFile}
              skillsControl={
                <SkillPicker
                  active={active}
                  disabled={Boolean(
                    view.composer.disabled || running || (view.composer.cloud && !tab.workspaceId),
                  )}
                  cwd={
                    desktop.library?.threads.find((thread) => thread.id === tab.threadId)
                      ?.sessionRef.metadata.cwd ?? view.composer.cwd
                  }
                  workspaceId={tab.workspaceId}
                  threadId={tab.threadId}
                  activeSkills={view.transcript.snapshot?.activeSkills}
                  onSettings={() =>
                    navigation.tabs.openSettings(view.composer.cloud ? "bot" : "skills")
                  }
                  onSelect={(name) =>
                    view.composer.onChange(`${view.composer.value.trimEnd()} $${name} `.trimStart())
                  }
                />
              }
            />
          </div>
        </div>
        {/* A new chat starts at the composer; the first message lets it settle at the bottom. */}
        <div
          aria-hidden="true"
          className={cn(
            "min-h-0 shrink basis-0 transition-[flex-grow] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
            view.welcome ? "grow-[1.1]" : "grow-0",
          )}
        />
      </div>
    </ToastScope>
  );
}
