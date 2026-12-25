import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { EnvironmentPicker } from "./environment-picker";
import { WorktreePicker } from "./worktree-picker";
import type { WorktreeDraft } from "./worktree-picker";
import { lazy, Suspense } from "react";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { Button } from "@/components/ui/button";

const ProjectPicker = lazy(() =>
  import("@/components/projects/project-picker").then((module) => ({
    default: module.ProjectPicker,
  })),
);

export function ComposerContext({
  projectName,
  cwd,
  worktree,
  busy,
  library,
  workspaceId,
  onProject,
  onCreateProject,
  cloud,
  onEnvironment,
  onSettings,
  worktreeDraft,
  worktreeUnsupported,
  onWorktreeDraft,
}: {
  worktreeDraft: WorktreeDraft;
  worktreeUnsupported?: string;
  onWorktreeDraft: (draft: WorktreeDraft) => void;
  cloud: boolean;
  onEnvironment: (cloud: boolean) => void;
  onSettings: () => void;
  projectName?: string;
  cwd?: string;
  worktree: boolean;
  busy: boolean;
  library: DesktopLibrary | null;
  workspaceId: string | null;
  onProject: (id: string | null) => void;
  onCreateProject: (rootPath: string, name: string, requestId: string) => Promise<void>;
}) {
  useTranslation();
  return (
    <div className="mx-3 -mb-4 flex min-h-9 flex-wrap items-center gap-x-1 gap-y-1 rounded-t-2xl border border-contrast/6 bg-surface-subtle px-1.5 pt-0.5 pb-4.5 text-[13px] text-subtle">
      <Suspense
        fallback={
          <Button variant="ghost" size="pill" disabled>
            {projectName ?? t("chat:composerContext.chooseAProject")}
          </Button>
        }
      >
        <ProjectPicker
          library={library}
          cloud={cloud}
          workspaceId={workspaceId}
          projectName={projectName}
          cwd={cwd}
          disabled={busy || !library}
          onSelect={onProject}
          onCreate={onCreateProject}
        />
      </Suspense>
      <EnvironmentPicker
        cloud={cloud}
        connected={library?.bot?.status === "connected"}
        disabled={busy}
        onChange={onEnvironment}
        onSettings={onSettings}
      />
      <span className="ml-auto flex min-w-0 items-center">
        <WorktreePicker
          workspaceId={workspaceId}
          worktree={worktree}
          draft={worktreeDraft}
          disabled={busy || !library}
          onChange={onWorktreeDraft}
          {...(worktreeUnsupported ? { unsupported: worktreeUnsupported } : {})}
        />
      </span>
    </div>
  );
}
