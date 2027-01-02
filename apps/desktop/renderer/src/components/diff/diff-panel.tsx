import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DiffContent } from "@eta/core/shared/diff";
import { useWorkspaceDiff, type WorkspaceDiffQuery } from "@/agent/use-code-diff";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useDiffQuery } from "@/agent/use-diff-query";
import { DiffPreview } from "./diff-preview";
import { DiffFileTree } from "./diff-file-tree";
import { DiffFilePane } from "./diff-file-pane";

export interface DiffHistorySelection {
  threadId: string;
  changeId: string;
  path: string;
  /** New navigation intent, even when opening the same modification again. */
  requestId?: string;
}

interface DiffPanelProps {
  workspaceId?: string;
  history?: DiffHistorySelection;
  workspaceTarget?: { path: string; requestId: string };
  active: boolean;
  /** A completed modification or turn, not each streamed token. */
  revision?: number;
  /** Includes the remote connection admission, not only a URL or workspace ID. */
  connectionKey?: string;
  workspace?: WorkspaceDiffQuery;
  onWorkspaceSelect?: () => void;
  onAddToChat?: (snippet: string) => void;
}

function Notice({ loading, children }: { loading?: boolean; children: React.ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 p-3 text-xs text-subtle">
      {loading && <Spinner size="xs" />}
      {children}
    </div>
  );
}

/** One inspector view shares the renderer, but never the data source, of historical and live diffs. */
export function DiffPanel({
  workspaceId,
  history,
  workspaceTarget,
  active,
  revision = 0,
  connectionKey = "local",
  workspace,
  onWorkspaceSelect,
  onAddToChat,
}: DiffPanelProps) {
  useTranslation();
  const historyKey = JSON.stringify([connectionKey, history?.threadId, history?.changeId]);
  const navigationKey = JSON.stringify([historyKey, history?.requestId]);
  const [selection, setSelection] = useState({
    navigationKey,
    source: history ? "history" : "workspace",
  });
  const source =
    selection.navigationKey !== navigationKey
      ? history
        ? "history"
        : "workspace"
      : selection.source;
  useEffect(() => {
    setSelection((previous) =>
      previous.navigationKey === navigationKey
        ? previous
        : { navigationKey, source: history ? "history" : "workspace" },
    );
  }, [navigationKey, Boolean(history)]);
  const scope = "all";
  const workspaceKey = JSON.stringify([connectionKey, workspaceId, scope]);
  const [selectedPaths, setSelectedPaths] = useState<Record<string, string>>(() =>
    workspaceTarget ? { [workspaceKey]: workspaceTarget.path } : {},
  );
  const handledWorkspaceTarget = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!workspaceTarget || handledWorkspaceTarget.current === workspaceTarget.requestId) return;
    handledWorkspaceTarget.current = workspaceTarget.requestId;
    setSelectedPaths((previous) => ({ ...previous, [workspaceKey]: workspaceTarget.path }));
    setSelection({ navigationKey, source: "workspace" });
  }, [workspaceTarget, workspaceKey, navigationKey]);
  const [collapsedPaths, setCollapsedPaths] = useState<Record<string, ReadonlySet<string>>>({});
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const positions = useRef(new Map<string, number>());
  // The shell probes availability even while closed; reuse that admission when present.
  const localWorkspace = useWorkspaceDiff({
    workspaceId,
    connectionKey,
    revision,
    enabled: active && !workspace,
  });
  const list = workspace ?? localWorkspace;
  const files = list.status === "ready" && list.value.status === "ready" ? list.value.files : [];
  const file = files.find((entry) => entry.path === selectedPaths[workspaceKey]) ?? files[0];
  const listRevision =
    list.status === "ready" && list.value.status === "ready" ? list.value.revision : undefined;
  const contentKey =
    source === "history" ? navigationKey : JSON.stringify([workspaceKey, file?.id]);
  const contentRevision =
    source === "history" ? historyRefresh : JSON.stringify([listRevision, list.generation]);
  const content = useDiffQuery<DiffContent>(
    contentKey,
    active && (source === "history" ? Boolean(history) : Boolean(file && listRevision)),
    () =>
      source === "history"
        ? window.eta.fileChangeDiff({ threadId: history!.threadId, changeId: history!.changeId })
        : window.eta.workspaceFileDiff({
            workspaceId: workspaceId!,
            scope,
            entryId: file!.id,
            expectedRevision: listRevision!,
          }),
    contentRevision,
  );
  const location = source === "history" ? historyKey : JSON.stringify([workspaceKey, file?.path]);
  const retry = (
    <Button
      variant="secondary"
      size="compact"
      onClick={() =>
        source === "history" ? setHistoryRefresh((value) => value + 1) : list.refresh()
      }
    >
      {t("diff:retry")}
    </Button>
  );
  if (!active) return null;
  let body;
  if (
    source === "workspace" &&
    (!workspaceId || list.status !== "ready" || list.value.status !== "ready" || !file)
  )
    body = null;
  else if (content.status === "loading") body = <Notice loading>{t("diff:loading")}</Notice>;
  else if (content.status === "error")
    body = (
      <Notice>
        <span>{t("diff:error")}</span>
        {retry}
      </Notice>
    );
  else if (content.value.status === "unavailable")
    body = (
      <Notice>
        <span>{t(`diff:reason.${content.value.reason}`)}</span>
        {content.value.reason === "stale" && retry}
      </Notice>
    );
  else if (!content.value.patch.trim()) body = <Notice>{t("diff:noDifference")}</Notice>;
  else
    body = (
      <DiffPreview
        patch={content.value.patch}
        layout="unified"
        location={location}
        positions={positions.current}
        filePath={source === "history" ? history?.path : file?.path}
        onAddToChat={onAddToChat}
      />
    );
  let fileTree;
  if (!workspaceId) fileTree = <Notice>{t("diff:noWorkspace")}</Notice>;
  else if (list.status === "loading") fileTree = <Notice loading>{t("diff:loading")}</Notice>;
  else if (list.status === "error")
    fileTree = (
      <Notice>
        <span>{t("diff:error")}</span>
        <Button variant="secondary" size="compact" onClick={list.refresh}>
          {t("diff:retry")}
        </Button>
      </Notice>
    );
  else if (list.value.status === "not-repository")
    fileTree = <Notice>{t("diff:notRepository")}</Notice>;
  else if (!files.length) fileTree = <Notice>{t("diff:noChanges")}</Notice>;
  else
    fileTree = (
      <DiffFileTree
        key={workspaceKey}
        files={files}
        collapsed={collapsedPaths[workspaceKey] ?? new Set()}
        onToggle={(path) =>
          setCollapsedPaths((previous) => {
            const next = new Set(previous[workspaceKey]);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return { ...previous, [workspaceKey]: next };
          })
        }
        selectedId={source === "workspace" ? file?.id : undefined}
        onSelect={(entry) => {
          setSelectedPaths((previous) => ({ ...previous, [workspaceKey]: entry.path }));
          setSelection({ navigationKey, source: "workspace" });
          onWorkspaceSelect?.();
        }}
      />
    );
  return (
    <section aria-label={t("diff:title")} className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
      <DiffFilePane>
        {source === "history" && history && (
          <div
            className="mb-1 flex items-center gap-1.5 rounded-md bg-contrast/[0.04] px-2 py-1 text-[11px] text-subtle dark:text-muted"
            title={history.path}
          >
            <span className="shrink-0 font-medium">{t("diff:history")}</span>
            <span className="min-w-0 truncate">
              {history.path.split("/").at(-1) || history.path}
            </span>
          </div>
        )}
        {fileTree}
        {list.status === "ready" && list.value.status === "ready" && list.value.truncated && (
          <Notice>{t("diff:truncated")}</Notice>
        )}
      </DiffFilePane>
    </section>
  );
}
