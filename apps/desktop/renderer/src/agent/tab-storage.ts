import type { DesktopTab, DesktopTabState, DesktopTabs } from "./desktop-tabs";
import { validateSshBinding } from "@eta/ssh/parse";
import { sshSourceKinds, type SshBinding, type SshSourceKind } from "@eta/core/shared/ssh";

const STORAGE_KEY = "eta.desktop-tabs.v1";
type SavedTabs = Pick<DesktopTabState, "tabs" | "activeId">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSshBinding(value: unknown): SshBinding | undefined {
  if (!isRecord(value) || typeof value.target !== "string") return undefined;
  const source =
    typeof value.source === "string" && (sshSourceKinds as readonly string[]).includes(value.source)
      ? (value.source as SshSourceKind)
      : undefined;
  try {
    return validateSshBinding({
      target: value.target,
      ...(typeof value.label === "string" ? { label: value.label } : {}),
      ...(typeof value.host === "string" ? { host: value.host } : {}),
      ...(typeof value.user === "string" ? { user: value.user } : {}),
      ...(typeof value.port === "number" ? { port: value.port } : {}),
      ...(typeof value.identityFile === "string" ? { identityFile: value.identityFile } : {}),
      ...(typeof value.proxyJump === "string" ? { proxyJump: value.proxyJump } : {}),
      ...(typeof value.configFile === "string" ? { configFile: value.configFile } : {}),
      ...(typeof value.remoteCwd === "string" ? { remoteCwd: value.remoteCwd } : {}),
      ...(source ? { source } : {}),
    });
  } catch {
    return undefined;
  }
}

function readTab(value: unknown): DesktopTab | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return;
  switch (value.kind) {
    case "conversation": {
      if (value.workspaceId !== null && typeof value.workspaceId !== "string") return;
      const ssh = readSshBinding(value.ssh);
      return {
        id: value.id,
        kind: value.kind,
        workspaceId: value.workspaceId,
        ...(value.projectless === true ? { projectless: true } : {}),
        threadId: typeof value.threadId === "string" ? value.threadId : undefined,
        ...(value.environment === "cloud"
          ? { environment: "cloud" as const }
          : value.environment === "ssh"
            ? { environment: "ssh" as const }
            : {}),
        ...(ssh ? { ssh } : {}),
        draft: typeof value.draft === "string" ? value.draft : "",
        ...(value.sandboxMode === "read-only" ||
        value.sandboxMode === "workspace-write" ||
        value.sandboxMode === "danger-full-access"
          ? { sandboxMode: value.sandboxMode }
          : {}),
      };
    }
    case "browser": {
      if (typeof value.url !== "string") return;
      const url = URL.canParse(value.url) && /^https?:\/\//i.test(value.url) ? value.url : "";
      return {
        id: value.id,
        kind: value.kind,
        url,
        title: typeof value.title === "string" ? value.title : "",
      };
    }
    case "settings":
      // The page is validated when rendered, so a removed category falls back instead of blanking.
      return {
        id: value.id,
        kind: value.kind,
        ...(typeof value.category === "string" && value.category
          ? { category: value.category }
          : {}),
      };
    case "compute":
    case "plugins":
      return { id: value.id, kind: value.kind };
  }
}

/** Persisted data is validated here; the tab model only accepts valid state. */
export function restoreTabs(raw: unknown): SavedTabs | undefined {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.tabs)) return;
  const tabs: DesktopTab[] = [];
  const identities = new Set<string>();
  const tabIds = new Set<string>();
  for (const value of raw.tabs as unknown[]) {
    const tab = readTab(value);
    if (!tab) continue;
    const identity =
      tab.kind === "settings"
        ? "settings"
        : tab.kind === "compute"
          ? "compute"
          : tab.kind === "plugins"
            ? "plugins"
            : tab.kind === "conversation" && tab.threadId
              ? `thread:${tab.threadId}`
              : `tab:${tab.id}`;
    if (identities.has(identity) || tabIds.has(tab.id)) continue;
    identities.add(identity);
    tabIds.add(tab.id);
    tabs.push(tab);
  }
  if (!tabs.length) return;
  return {
    tabs,
    activeId: tabs.find((tab) => tab.id === raw.activeId)?.id ?? tabs[0]!.id,
  };
}

export function readTabs(storage: Pick<Storage, "getItem">): SavedTabs | undefined {
  try {
    return restoreTabs(JSON.parse(storage.getItem(STORAGE_KEY) ?? "null"));
  } catch (error) {
    console.warn("Unable to restore desktop tabs", error);
  }
}

/** Batch draft edits, and flush the latest selection before the renderer leaves. */
export function persistTabs(
  tabs: DesktopTabs,
  storage: Pick<Storage, "setItem">,
  target: EventTarget,
) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(pending);
    const { tabs: open, activeId } = tabs.getSnapshot();
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, tabs: open, activeId }));
    } catch (error) {
      console.warn("Unable to save desktop tabs", error);
    }
  };
  const unsubscribe = tabs.subscribe(() => {
    clearTimeout(pending);
    pending = setTimeout(save, 250);
  });
  target.addEventListener("pagehide", save);
  return () => {
    unsubscribe();
    target.removeEventListener("pagehide", save);
    save();
  };
}
