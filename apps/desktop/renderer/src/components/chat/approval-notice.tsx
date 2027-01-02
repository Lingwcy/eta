import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Bot, Check, ChevronRight, Copy, ShieldQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { SandboxApproval, SandboxReviewSkip } from "@eta/core/shared/sandbox";

function CommandCopyButton({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(command)
      .then(() => {
        if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
        setCopied(true);
        setStatusMessage(t("chat:codeBlock.copied"));
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          setStatusMessage("");
          timerRef.current = undefined;
        }, 1500);
      })
      .catch(() => {
        setCopied(false);
      });
  };

  return (
    <span
      className={cn(
        "absolute top-1 right-1 transition-opacity duration-(--eta-duration-fast) motion-reduce:transition-none",
        copied
          ? "opacity-100"
          : "opacity-0 group-hover/cmd:opacity-100 group-focus-within/cmd:opacity-100 [@media(hover:none)]:opacity-100",
      )}
    >
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        title={t(copied ? "chat:codeBlock.copied" : "chat:codeBlock.copy")}
        onClick={handleCopy}
      >
        {copied ? (
          <Check size={12} strokeWidth={2} className="text-success-text-600" aria-hidden="true" />
        ) : (
          <Copy size={12} strokeWidth={1.85} aria-hidden="true" />
        )}
      </Button>
      <span className="sr-only" role="status">
        {statusMessage}
      </span>
    </span>
  );
}

type Reuse = "call" | "run";

const skipped = () =>
  ({
    "requires-user": t("chat:approvalNotice.onlyYouCanApproveThisScope"),
    "reviewer-unavailable": t("chat:approvalNotice.theReviewModelIsUnavailableYourApproval"),
    timeout: t("chat:approvalNotice.automaticReviewTimedOutYourApprovalIs"),
    "invalid-output": t("chat:approvalNotice.theReviewResultCouldNotBeParsed"),
    "circuit-breaker": t("chat:approvalNotice.repeatedAutomaticDenialsYourApprovalIsNeeded"),
    "tool-budget": t("chat:approvalNotice.theReviewExceededItsToolCallLimit"),
    interrupted: t("chat:approvalNotice.theReviewWasInterruptedYourApprovalIs"),
  }) satisfies Record<SandboxReviewSkip, string>;

/** What automatic review has said about a request that still waits for the user. */
function reviewNote(request: SandboxApproval) {
  const review = request.review;
  if (!review) return undefined;
  if (review.status === "reviewing")
    return review.toolCalls?.length
      ? t("chat:approvalNotice.automaticReviewCheckedItems", { count: review.toolCalls.length })
      : t("chat:approvalNotice.automaticReviewInProgress");
  if (review.status === "escalated")
    return t("chat:approvalNotice.theReviewerRecommendsYourConfirmation", {
      value1: review.risk === "high" ? t("chat:approvalNotice.highRisk") : "",
      value2: review.rationale ?? "",
    });
  if (review.status === "skipped" && review.skippedReason) return skipped()[review.skippedReason];
  return undefined;
}

function historyLabel(request: SandboxApproval) {
  if (request.decidedBy === "reuse") return t("chat:approvalNotice.reusingApprovalForThisRun");
  return request.status === "denied"
    ? t("chat:approvalNotice.automaticallyDenied")
    : t("chat:approvalNotice.automaticallyApproved");
}

function Scope({ request }: { request: SandboxApproval }) {
  useTranslation();
  return (
    <div className="mx-1.5 mt-1 space-y-1 rounded-lg bg-surface/75 px-2.5 py-2 text-[11px]/4.5 text-secondary">
      {request.gitMetadata && (
        <p className="break-all">
          {t("chat:approvalNotice.gitMetadata")}
          {request.gitMetadata.branch
            ? t("chat:approvalNotice.branch", { branch: request.gitMetadata.branch })
            : ""}
          {t("chat:approvalNotice.repository")}
          {request.gitMetadata.commonDir}
        </p>
      )}
      {request.readableRoots.length > 0 && (
        <p className="break-all">
          {t("chat:approvalNotice.readScope")}
          {request.readableRoots.join("、")}
        </p>
      )}
      {request.writableRoots.length > 0 && (
        <p className="break-all">
          {t("chat:approvalNotice.writeScope")}
          {request.writableRoots.join("、")}
        </p>
      )}
      {request.networkAccess && (
        <p>{t("chat:approvalNotice.thisOperationWillHaveNetworkAccess")}</p>
      )}
      {request.review?.toolCalls?.length ? (
        <p className="break-all">
          {t("chat:approvalNotice.theReviewerChecked")}
          {request.review.toolCalls.map((call) => call.summary).join("、")}
        </p>
      ) : null}
      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-md bg-contrast/[0.04] p-2 font-mono text-[11px]/4 text-heading">
        {JSON.stringify(request.args, null, 2)}
      </pre>
    </div>
  );
}

export function ApprovalNotice({
  requests,
  history = [],
  busy,
  onDecision,
}: {
  requests: readonly SandboxApproval[];
  /** Recent automatic decisions, shown collapsed so the user can see what was granted on their behalf. */
  history?: readonly SandboxApproval[];
  busy: boolean;
  onDecision: (id: string, approved: boolean, reuse?: Reuse) => void;
}) {
  useTranslation();
  if (!requests.length && !history.length) return null;
  return (
    <div className="mx-3 -mb-4 rounded-t-2xl bg-surface-subtle/90 pb-4.5 text-heading">
      <ScrollAreaRoot>
        <ScrollAreaViewport className="h-auto max-h-[min(280px,35vh)]">
          <ScrollAreaContent gutter="overlay">
            {requests.map((request) => {
              const note = reviewNote(request);
              const reviewing = request.review?.status === "reviewing";
              const highRisk =
                request.review?.status === "escalated" && request.review.risk === "high";
              return (
                <section
                  key={request.id}
                  aria-label={t("chat:approvalNotice.approvalRequested", { tool: request.tool })}
                  className="px-1.5 py-2 not-first:border-t not-first:border-contrast/[0.06]"
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-1.5">
                    <span className="grid size-5 shrink-0 place-items-center rounded-md bg-warning-tint-50 text-warning-text-600">
                      <ShieldQuestion size={12.5} strokeWidth={1.85} aria-hidden="true" />
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-heading">
                        {t("chat:approvalNotice.approvalRequested2")}
                        {request.gitMetadata ? t("chat:approvalNotice.gitWrites") : request.tool}
                      </span>
                      {request.networkAccess && (
                        <span className="shrink-0 rounded-full bg-contrast/[0.05] px-1.5 py-px text-[10px]/3.5 font-medium text-subtle">
                          {t("chat:approvalNotice.network")}
                        </span>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                      <Button
                        variant="default"
                        size="compact"
                        disabled={busy}
                        title={t("chat:approvalNotice.approveThisOperationOnly")}
                        onClick={() => onDecision(request.id, true)}
                      >
                        {t("chat:approvalNotice.approveOnce")}
                      </Button>
                      {request.reusable && (
                        <Button
                          variant="secondary"
                          size="compact"
                          disabled={busy}
                          title={t("chat:approvalNotice.doNotAskAgainForTheSame")}
                          onClick={() => onDecision(request.id, true, "run")}
                        >
                          {t("chat:approvalNotice.allowForThisRun")}
                        </Button>
                      )}
                      <Button
                        variant="ghost-muted"
                        size="compact"
                        disabled={busy}
                        onClick={() => onDecision(request.id, false)}
                      >
                        {t("chat:approvalNotice.deny")}
                      </Button>
                    </div>
                  </div>
                  {typeof request.args.command === "string" && (
                    <div className="group/cmd relative mx-1.5 my-1.5">
                      <pre
                        title={request.args.command}
                        className="line-clamp-3 rounded-lg bg-surface/90 py-1.5 pr-8 pl-2.5 font-mono text-xs/5 break-all whitespace-pre-wrap text-heading"
                      >
                        {request.args.command}
                      </pre>
                      <CommandCopyButton command={request.args.command} />
                    </div>
                  )}
                  {note && (
                    <p
                      className={
                        highRisk
                          ? "mx-1.5 mt-1 rounded-lg bg-warning-tint-50/90 px-2.5 py-1.5 text-[11px]/4 break-all text-warning-text-900"
                          : "mt-1 flex items-center gap-1.5 px-1.5 text-[11px]/4 break-all text-secondary"
                      }
                    >
                      {reviewing && <Spinner size="xs" />}
                      <span>{note}</span>
                    </p>
                  )}
                  {request.reusable && (
                    <p className="mt-1 px-1.5 text-[11px]/4 text-subtle">
                      {t("chat:approvalNotice.afterAllowingThisScopeForTheRun")}
                    </p>
                  )}
                  <details className="group mt-1 text-xs">
                    <summary
                      aria-label={t("chat:approvalNotice.viewPermissionDetails", {
                        reason: request.reason,
                      })}
                      title={request.reason}
                      className="flex cursor-pointer list-none items-start gap-1.5 rounded-[5px] px-1.5 py-1 text-secondary outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/5 focus-visible:ring-2 focus-visible:ring-focus-ring-400 [&::-webkit-details-marker]:hidden"
                    >
                      <ChevronRight
                        size={12}
                        strokeWidth={1.7}
                        className="mt-0.5 shrink-0 transition-transform duration-(--eta-duration-fast) group-open:rotate-90 motion-reduce:transition-none"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate leading-4 group-open:whitespace-normal group-open:break-all">
                        {request.reason}
                      </span>
                    </summary>
                    <Scope request={request} />
                  </details>
                </section>
              );
            })}
            {history.length > 0 && (
              <details
                className="group/history px-1.5 pt-1 text-[11px] not-first:border-t not-first:border-contrast/[0.06]"
                aria-label={t("chat:approvalNotice.automaticReviewHistory")}
              >
                <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-[5px] px-1.5 py-1 text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/5 focus-visible:ring-2 focus-visible:ring-focus-ring-400 [&::-webkit-details-marker]:hidden">
                  <Bot size={13} strokeWidth={1.7} className="shrink-0" aria-hidden="true" />
                  <span className="flex-1">
                    {t("chat:approvalNotice.historyCount", { count: history.length })}
                  </span>
                  <ChevronRight
                    size={12}
                    strokeWidth={1.7}
                    className="shrink-0 transition-transform duration-(--eta-duration-fast) group-open/history:rotate-90 motion-reduce:transition-none"
                    aria-hidden="true"
                  />
                </summary>
                {history.toReversed().map((request) => (
                  <details key={request.id} className="group mt-0.5">
                    <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded-[5px] px-1.5 py-1 text-secondary outline-none hover:bg-contrast/5 focus-visible:bg-contrast/5 [&::-webkit-details-marker]:hidden">
                      <ChevronRight
                        size={12}
                        strokeWidth={1.7}
                        className="mt-0.5 shrink-0 transition-transform duration-(--eta-duration-fast) group-open:rotate-90 motion-reduce:transition-none"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate group-open:whitespace-normal group-open:break-all">
                        {historyLabel(request)} ·{" "}
                        {request.gitMetadata ? t("chat:approvalNotice.gitWrites") : request.tool}
                        {request.review?.rationale ? ` · ${request.review.rationale}` : ""}
                      </span>
                    </summary>
                    {request.review?.reviewer && (
                      <p className="mx-2 mt-1 text-subtle">
                        {t("chat:approvalNotice.reviewModel")}
                        {request.review.reviewer.provider}/{request.review.reviewer.modelId}
                      </p>
                    )}
                    <Scope request={request} />
                  </details>
                ))}
              </details>
            )}
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar />
      </ScrollAreaRoot>
    </div>
  );
}
