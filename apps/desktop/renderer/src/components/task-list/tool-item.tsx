import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import {
  ScheduleToolNotice,
  scheduleToolResult,
} from "@/components/schedules/schedule-tool-notice";
import { useMessageExpansion } from "@/components/chat/chat-message-state";
import { CircleX, FileDiff } from "lucide-react";
import type { SnapshotTool } from "@eta/core/agent/protocol";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Reveal } from "@/components/ui/reveal";
import { Spinner } from "@/components/ui/spinner";
import { toolIcon, toolTarget } from "./tool-rows";
import { ToolDetailsPanel } from "./tool-details-panel";
import { computerScreenshotImages, ToolScreenshotPreview } from "./tool-screenshot-preview";
import { useFileChangeAction } from "@/agent/file-diff-actions";
import { Button } from "@/components/ui/button";

/** Tool details start collapsed; result updates preserve the chosen display mode. */
export function ToolItem({ tool }: { tool: SnapshotTool }) {
  useTranslation();
  const schedule = scheduleToolResult(tool);
  if (schedule) return <ScheduleToolNotice result={schedule} />;
  if (tool.toolName === "schedule" && tool.args.action !== "list" && tool.status === "running")
    return (
      <div className="flex items-center gap-2 py-1 text-xs text-subtle">
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <Spinner size="xs" tone="brand" />
        </span>
        <span>
          {t("chat:toolItem.processingScheduledTask")}
          {typeof tool.args.name === "string" ? ` · ${tool.args.name}` : ""}
        </span>
      </div>
    );
  return <GenericToolItem tool={tool} />;
}

function GenericToolItem({ tool }: { tool: SnapshotTool }) {
  useTranslation();
  const [open, setOpen] = useMessageExpansion(`tool:${tool.toolCallId}`);
  const openDiff = useFileChangeAction(tool);
  const failed = tool.status === "settled" && tool.isError;
  const running = tool.status === "running";
  const waiting = tool.status === "waiting";
  const preparing = tool.status === "generating" || tool.status === "pending";
  const Icon = failed ? CircleX : toolIcon(tool.toolName);
  const label = preparing
    ? t(tool.status === "generating" ? "chat:toolItem.generating" : "chat:toolItem.pending", {
        toolName: tool.toolName,
      })
    : failed
      ? t("chat:toolItem.failed", { toolName: tool.toolName })
      : waiting
        ? t(
            tool.toolName === "ask_user"
              ? "chat:toolItem.awaitingAnswer"
              : "chat:toolItem.awaitingApproval",
            { toolName: tool.toolName },
          )
        : tool.status === "settled"
          ? t("chat:toolItem.completed", { toolName: tool.toolName })
          : running
            ? t("chat:toolItem.running", { toolName: tool.toolName })
            : tool.status === "stopped"
              ? t("chat:toolItem.stopped", { toolName: tool.toolName })
              : t("chat:toolItem.noResultRecorded", { toolName: tool.toolName });
  const busy = running || preparing;
  // Without a description, the tool and what it works on say more than its status.
  const target = tool.description || preparing ? undefined : toolTarget(tool);
  const answering = waiting && tool.toolName === "ask_user";
  const stateLabel = t(
    answering
      ? "chat:toolItem.state.answering"
      : `chat:toolItem.state.${failed ? "failed" : tool.status}`,
  );
  const screenshots = computerScreenshotImages(tool);
  return (
    <Reveal>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex min-w-0 items-center">
          <div className="min-w-0 flex-1">
            <CollapsibleTrigger
              variant="ghost-muted"
              size="menu-item"
              title={label}
              aria-label={`${tool.description ? `${tool.description} · ` : ""}${label} · ${t(
                "chat:toolItem.details",
                {
                  value1: open ? t("chat:toolItem.collapseAll") : t("chat:toolItem.expand"),
                  toolName: tool.toolName,
                },
              )}`}
            >
              {busy ? (
                <span className="flex size-3.5 shrink-0 items-center justify-center">
                  <Spinner size="xs" tone={running ? "brand" : "neutral"} />
                </span>
              ) : (
                <Icon
                  size={14}
                  aria-hidden="true"
                  className={cn(failed && "text-danger-text-600")}
                />
              )}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  running && "text-strong",
                  failed && "text-danger-text-600",
                )}
                title={tool.description}
              >
                {tool.description ??
                  (target ? (
                    <>
                      {tool.toolName} <span className="ml-1 font-mono text-[11px]">{target}</span>
                    </>
                  ) : (
                    label
                  ))}
              </span>
              {(tool.description || target) && tool.status !== "settled" && (
                <span className={busy ? "sr-only" : "shrink-0 text-xs"}>{stateLabel}</span>
              )}
            </CollapsibleTrigger>
          </div>
          {openDiff && (
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("inspector:fileChange.view")}
              title={t("inspector:fileChange.view")}
              onClick={openDiff}
            >
              <FileDiff size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
        {screenshots.length > 0 && <ToolScreenshotPreview tool={tool} images={screenshots} />}
        <CollapsibleContent>
          <ToolDetailsPanel tool={tool} hideImages={screenshots.length > 0} />
        </CollapsibleContent>
      </Collapsible>
    </Reveal>
  );
}
