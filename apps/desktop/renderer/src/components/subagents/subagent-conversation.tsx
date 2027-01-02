import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { isCloudId } from "../../../../src/shared/bot.ts";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { ImageAttachment } from "@eta/core/images/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { SnapshotResponse } from "@eta/core/agent/protocol";
import type { SubagentSummary } from "@eta/core/shared/subagents";
import { ChatTranscript } from "@/components/chat/chat-transcript";
import { appendQuoteToDraft, focusComposerTextarea } from "@/components/chat/chat-quote";
import { CompositeInput } from "@/components/input";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { RunningIndicator } from "@/components/ui/running-indicator";
import { ToastNotice } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { subagentStatus } from "./subagent-status";
import { ApprovalNotice } from "@/components/chat/approval-notice";

const statusDots: Record<SubagentSummary["status"], string> = {
  running: "bg-brand",
  queued: "bg-contrast/30",
  paused: "bg-warning-text-500",
  completed: "bg-success-text-500",
  failed: "bg-danger-fill-500",
  stopped: "bg-contrast/25",
};

const statusBadgeText: Record<SubagentSummary["status"], string> = {
  running: "text-heading",
  queued: "text-subtle",
  paused: "text-warning-text-600",
  completed: "text-success-text-600",
  failed: "text-danger-text-600",
  stopped: "text-muted",
};

export function SubagentConversation({
  threadId,
  child,
  draft,
  onDraft,
  active,
  findRequestId,
  blocked,
  onBack,
  library,
}: {
  threadId: string;
  child: SubagentSummary;
  draft: string;
  onDraft: (draft: string) => void;
  active: boolean;
  findRequestId?: number;
  blocked: boolean;
  onBack: () => void;
  library: DesktopLibrary | null;
}) {
  useTranslation();
  const [observation, setObservation] = useState<SnapshotResponse>();
  const [error, setError] = useState<Message>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!active) return;
    setError(undefined);
    let disposed = false;
    const unsubscribe = window.eta.subscribe(
      threadId,
      (event) => {
        if (disposed) return;
        if (event.type === "snapshot") {
          setObservation(event.value);
          setError(undefined);
        } else setError(event.message);
      },
      child.path,
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [threadId, child.path, active]);
  const snapshot = observation?.snapshot;
  const running =
    Boolean(snapshot?.operation || child.status === "running") && !snapshot?.recoveryRequired;
  const cloud = isCloudId(threadId);
  const source = cloud ? library?.bot?.library : library;
  const enabled = source?.settings.subagents?.enabled !== false;
  const reference = snapshot?.configuration.model ?? child.model;
  const catalogModel = source?.models.find(
    (model) => model.provider === reference?.provider && model.id === reference.modelId,
  );
  const thinkingLevel = snapshot?.configuration.thinkingLevel ?? "off";
  const model =
    catalogModel ??
    (reference && {
      provider: reference.provider,
      id: reference.modelId,
      name: reference.modelId,
      thinkingLevels: [thinkingLevel],
    });
  const act = async (
    action: "send" | "stop",
    message?: string,
    images?: readonly ImageAttachment[],
  ) => {
    setBusy(true);
    setError(undefined);
    try {
      await window.eta.subagent(threadId, {
        action,
        path: child.path,
        ...(message ? { message } : {}),
        ...(images?.length ? { images } : {}),
      });
    } catch (error) {
      setError(
        describeError(error, localizedMessage("inspector:subagentConversation.operationFailed")),
      );
      throw error;
    } finally {
      setBusy(false);
    }
  };
  const composerDisabled = busy || blocked || !observation || !enabled;
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  const activeRef = useRef(active);
  activeRef.current = active;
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
    const nextDraft = appendQuoteToDraft(draftRef.current, selectedText);
    if (nextDraft === draftRef.current) return;
    onDraftRef.current(nextDraft);
    if (quoteFocusFrameRef.current !== null) {
      cancelAnimationFrame(quoteFocusFrameRef.current);
    }
    quoteFocusFrameRef.current = requestAnimationFrame(() => {
      quoteFocusFrameRef.current = null;
      if (!activeRef.current) return;
      focusComposerTextarea(composerWrapRef.current);
    });
  }, []);
  return (
    <>
      <ToastNotice
        message={error ?? child.error}
        active={active}
        title={localizedMessage(
          "inspector:subagentConversation.theSubagentActionCouldNotBeCompleted",
        )}
      />
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-contrast/[0.06] px-2.5">
        <Button variant="ghost-muted" size="compact" onClick={onBack}>
          <ArrowLeft size={13.5} aria-hidden="true" />
          {t("inspector:subagentConversation.mainChat")}
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs" title={child.path}>
          {child.path.includes("/") ? (
            <>
              <span className="text-muted">
                {child.path.slice(0, child.path.lastIndexOf("/") + 1)}
              </span>
              <span className="font-medium text-heading">
                {child.path.slice(child.path.lastIndexOf("/") + 1)}
              </span>
            </>
          ) : (
            <span className="font-medium text-heading">{child.path}</span>
          )}
        </span>
        <span
          role="status"
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full bg-contrast/[0.045] px-2 py-0.5 text-[11px] font-medium",
            statusBadgeText[child.status],
          )}
        >
          {running ? (
            <RunningIndicator active={active} />
          ) : (
            <span
              className={cn("size-1.5 shrink-0 rounded-full", statusDots[child.status])}
              aria-hidden="true"
            />
          )}
          {subagentStatus()[child.status]}
        </span>
      </div>
      <ChatTranscript
        key={`${threadId}:${child.path}`}
        snapshot={snapshot}
        running={running}
        onQuote={composerDisabled ? undefined : handleQuote}
        active={active}
        findRequestId={findRequestId}
      >
        {snapshot?.recoveryRequired && (
          <Alert tone="warning">
            {t("inspector:subagentConversation.resumeOrStopTheUnfinishedTaskIn")}
          </Alert>
        )}
        {child.status === "stopped" && (
          <output className="text-xs text-subtle">
            {t("inspector:subagentConversation.theTaskHasStoppedUnfinishedWorkWas")}
          </output>
        )}
      </ChatTranscript>
      <div className="w-full shrink-0 px-4 pb-4 min-[901px]:px-8">
        <div ref={composerWrapRef} className="mx-auto w-full max-w-[794px]">
          <ApprovalNotice
            requests={
              snapshot?.approvals?.filter(
                (request) => request.conversationId === String(child.conversationId),
              ) ?? []
            }
            busy={busy || blocked}
            history={
              snapshot?.approvalHistory?.filter(
                (request) => request.conversationId === String(child.conversationId),
              ) ?? []
            }
            onDecision={(id, approved, reuse) => {
              setBusy(true);
              void window.eta
                .decideApproval(threadId, id, approved, reuse)
                .catch((error: unknown) =>
                  setError(
                    describeError(
                      error,
                      localizedMessage("inspector:subagentConversation.approvalFailed"),
                    ),
                  ),
                )
                .finally(() => setBusy(false));
            }}
          />
          <CompositeInput
            value={draft}
            sandboxMode={snapshot?.sandbox?.mode}
            sandboxDisabled
            onChange={onDraft}
            model={model}
            models={source?.models}
            providers={library?.providers}
            thinkingLevel={thinkingLevel}
            contextTokens={observation?.contextTokens}
            contextWindow={catalogModel?.contextWindow}
            cwd={
              cloud
                ? undefined
                : library?.threads.find((thread) => thread.id === threadId)?.sessionRef.metadata.cwd
            }
            isRunning={running}
            allowSubmitWhileRunning
            isStopping={busy || snapshot?.operation?.status === "aborting"}
            onStop={() => void act("stop").catch(() => {})}
            disabled={composerDisabled}
            placeholder={
              !enabled
                ? t("inspector:subagentConversation.subagentsAreOffEnableThemAgainIn")
                : running
                  ? t("inspector:subagentConversation.adjustTheTaskOrRequestTheResults")
                  : t("inspector:subagentConversation.adjustTheDirection")
            }
            onSubmit={async (text, images) => {
              await act("send", text, images);
            }}
          />
        </div>
      </div>
    </>
  );
}
