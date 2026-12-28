import { worktreeBranchName } from "@eta/core/shared/git";
import type { DesktopLibraryController } from "./use-desktop-library";

export type ForkConversationMode = "current" | "worktree";

export interface ForkConversationOptions {
  readonly threadId: string;
  readonly atEntryId?: number;
  readonly mode: ForkConversationMode;
  readonly workspaceId?: string;
  readonly projectId?: string;
  readonly desktop: Pick<DesktopLibraryController, "act" | "refresh">;
  readonly onOpenThread?: (threadId: string, workspaceId: string) => void;
}

const randomSuffix = () => crypto.randomUUID().slice(0, 4);

/**
 * Forks an existing conversation (optionally at a specific transcript entry) in either the
 * current folder or a freshly created Git worktree, refreshes the library, and opens the fork.
 */
export async function forkConversation({
  threadId,
  atEntryId,
  mode,
  workspaceId,
  projectId,
  desktop,
  onOpenThread,
}: ForkConversationOptions): Promise<void> {
  if (typeof window.eta?.forkThread !== "function") return;
  const requestId = crypto.randomUUID();
  await desktop.act(async () => {
    let targetWorkspaceId = workspaceId;
    if (mode === "worktree") {
      if (!projectId || !workspaceId) {
        throw new Error("A Git project workspace is required to fork in a new Git worktree.");
      }
      const created = await window.eta.createWorktree({
        projectId,
        baseWorkspaceId: workspaceId,
        branch: { kind: "new", name: worktreeBranchName("fork", randomSuffix()) },
        requestId: `fork-worktree:${requestId}`,
      });
      if (!created.workspaceId) {
        throw new Error(created.reason || "Failed to create Git worktree.");
      }
      targetWorkspaceId = created.workspaceId;
    }
    const forked = await window.eta.forkThread!({
      threadId,
      ...(atEntryId !== undefined ? { atEntryId } : {}),
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      requestId,
    });
    await desktop.refresh();
    const resolvedWorkspaceId = forked.workspaceId ?? targetWorkspaceId;
    if (resolvedWorkspaceId) onOpenThread?.(forked.id, resolvedWorkspaceId);
  });
}
