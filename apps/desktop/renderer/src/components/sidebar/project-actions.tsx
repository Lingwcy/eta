import { useEffect, useRef, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Code2,
  Copy,
  Folder,
  FolderOpen,
  SquarePen,
  SquareTerminal,
} from "lucide-react";
import { t } from "@/i18n";
import { isCloudId } from "../../../../src/shared/bot.ts";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type {
  FileEditorOption,
  OpenFileTargetMode,
} from "../../../../src/shared/workspace-files.ts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSubmenu,
  ContextMenuSubmenuTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

export type SidebarWorkspace = DesktopLibrary["workspaces"][number];

export interface ProjectContextMenuProps {
  readonly workspace: SidebarWorkspace;
  readonly name: string;
  readonly archived?: boolean;
  readonly editors?: readonly FileEditorOption[];
  readonly onNew?: (workspaceId: string) => void;
  readonly onOpenTerminal?: (workspace: SidebarWorkspace, name: string) => void;
  readonly onOpenTarget?: (workspaceId: string, mode: OpenFileTargetMode) => void;
  readonly onOverlay?: (open: boolean) => void;
  readonly children: ReactElement;
}

export function ProjectContextMenu({
  workspace,
  name,
  archived = false,
  editors = [],
  onNew,
  onOpenTerminal,
  onOpenTarget,
  onOverlay,
  children,
}: ProjectContextMenuProps) {
  useTranslation();
  const cloud = isCloudId(workspace.id);
  const canNew = !archived && Boolean(onNew);
  const canTerminal = !cloud && Boolean(onOpenTerminal);
  const canOpenExternal = !cloud && Boolean(onOpenTarget);
  const canCopyPath = Boolean(workspace.cwd?.trim());
  const hasActions = canNew || canTerminal || canOpenExternal || canCopyPath;
  const openRef = useRef(false);
  const onOverlayRef = useRef(onOverlay);
  onOverlayRef.current = onOverlay;

  useEffect(() => {
    if (!hasActions && openRef.current) {
      openRef.current = false;
      onOverlayRef.current?.(false);
    }
  }, [hasActions]);

  useEffect(
    () => () => {
      if (!openRef.current) return;
      openRef.current = false;
      onOverlayRef.current?.(false);
    },
    [],
  );

  if (!hasActions) {
    return children;
  }

  const isMac = navigator.userAgent.includes("Mac");
  const hasPrimarySection = canNew || canTerminal || canOpenExternal;
  const handleOpenChange = (open: boolean) => {
    if (openRef.current === open) return;
    openRef.current = open;
    onOverlayRef.current?.(open);
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>
        {canNew && (
          <ContextMenuItem onClick={() => onNew!(workspace.id)}>
            <SquarePen size={16} aria-hidden="true" />
            {t("navigation:projectActions.newChat")}
          </ContextMenuItem>
        )}
        {canTerminal && (
          <ContextMenuItem onClick={() => onOpenTerminal!(workspace, name)}>
            <SquareTerminal size={16} aria-hidden="true" />
            {t("navigation:projectActions.openInTerminal")}
          </ContextMenuItem>
        )}
        {canOpenExternal && (
          <ContextMenuSubmenu>
            <ContextMenuSubmenuTrigger>
              <ArrowUpRight size={16} aria-hidden="true" />
              {t("navigation:projectActions.openWith")}
            </ContextMenuSubmenuTrigger>
            <ContextMenuContent submenu>
              {editors.map((editor) => (
                <ContextMenuItem
                  key={editor.id}
                  onClick={() =>
                    onOpenTarget!(workspace.id, { kind: "editor", editorId: editor.id })
                  }
                >
                  <Code2 size={16} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{editor.name}</span>
                </ContextMenuItem>
              ))}
              {editors.length > 0 && <ContextMenuSeparator />}
              <ContextMenuItem onClick={() => onOpenTarget!(workspace.id, { kind: "default" })}>
                <FolderOpen size={16} aria-hidden="true" />
                {isMac
                  ? t("navigation:projectActions.openInFinder")
                  : t("navigation:projectActions.openInFileManager")}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => onOpenTarget!(workspace.id, { kind: "reveal" })}>
                <Folder size={16} aria-hidden="true" />
                {isMac
                  ? t("navigation:projectActions.showInFinder")
                  : t("navigation:projectActions.showInFileManager")}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenuSubmenu>
        )}
        {hasPrimarySection && canCopyPath && <ContextMenuSeparator />}
        {canCopyPath && (
          <ContextMenuItem
            onClick={() => {
              void navigator.clipboard?.writeText(workspace.cwd).catch(() => {});
            }}
          >
            <Copy size={16} aria-hidden="true" />
            {t("navigation:projectActions.copyPath")}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
