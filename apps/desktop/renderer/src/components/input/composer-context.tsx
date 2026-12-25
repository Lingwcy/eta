import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { EnvironmentPicker } from "./environment-picker";
import { WorktreePicker } from "./worktree-picker";
import type { WorktreeDraft } from "./worktree-picker";
import { SshFolderPicker } from "./ssh-folder-picker";
import { useSshConnection } from "./use-ssh-connection";
import { lazy, Suspense } from "react";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { ComposerEnvironment } from "@/agent/desktop-tabs";
import type { SshBinding } from "@eta/core/shared/ssh";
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
  environment,
  onEnvironment,
  sshTarget,
  onSshTarget,
  onSshConfigPathChange,
  onSettings,
  worktreeDraft,
  worktreeUnsupported,
  onWorktreeDraft,
}: {
  worktreeDraft: WorktreeDraft;
  worktreeUnsupported?: string;
  onWorktreeDraft: (draft: WorktreeDraft) => void;
  environment: ComposerEnvironment;
  onEnvironment: (next: ComposerEnvironment) => void;
  sshTarget?: SshBinding;
  onSshTarget: (binding: SshBinding) => void;
  onSshConfigPathChange?: (configPath: string | null) => Promise<void> | void;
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
  const cloud = environment === "cloud";
  const ssh = environment === "ssh";
  const sshConnection = useSshConnection(ssh, sshTarget);

  return (
    <div className="mx-3 -mb-4 flex min-h-9 flex-wrap items-center gap-x-1 gap-y-1 rounded-t-2xl border border-contrast/6 bg-surface-subtle px-1.5 pt-0.5 pb-4.5 text-[13px] text-subtle">
      <EnvironmentPicker
        environment={environment}
        sshTarget={sshTarget}
        sshConfigPath={library?.settings.sshConfigPath ?? undefined}
        sshConnection={sshConnection.view}
        onRetrySsh={sshConnection.retry}
        onAnswerSshAuth={(value) => void sshConnection.answerPrompt(value)}
        onCancelSshAuth={sshConnection.cancelPrompt}
        connected={library?.bot?.status === "connected"}
        disabled={busy}
        onChange={onEnvironment}
        onSelectSsh={onSshTarget}
        onConfigPathChange={onSshConfigPathChange}
        onSettings={onSettings}
      />
      {ssh && sshTarget && sshConnection.view.status === "connected" && (
        <SshFolderPicker
          binding={sshTarget}
          homeDir={sshConnection.view.homeDir}
          disabled={busy}
          onSelectFolder={(remoteCwd) => {
            const { remoteCwd: _old, ...rest } = sshTarget;
            onSshTarget(remoteCwd ? { ...rest, remoteCwd } : rest);
          }}
        />
      )}
      {!ssh && (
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
      )}
      {!ssh && (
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
      )}
    </div>
  );
}
