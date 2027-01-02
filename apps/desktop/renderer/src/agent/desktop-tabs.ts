import { isCloudId } from "../../../src/shared/bot.ts";
import type { WorkspaceMetadata } from "@eta/core/shared/workspaces";
import { sshBindingEquals, type SshBinding } from "@eta/core/shared/ssh";

export type ComposerEnvironment = "local" | "cloud" | "ssh";

export interface ConversationTab {
  sandboxMode?: import("@eta/core/shared/sandbox").SandboxMode;
  id: string;
  kind: "conversation";
  threadId?: string;
  workspaceId: string | null;
  draft: string;
  environment?: ComposerEnvironment;
  ssh?: SshBinding;
  projectless?: boolean;
}

export interface BrowserTab {
  id: string;
  kind: "browser";
  url: string;
  title: string;
}

export interface SettingsTab {
  id: string;
  kind: "settings";
  category?: string;
  categoryRevision?: number;
}

export interface ComputeTab {
  id: string;
  kind: "compute";
}

export interface PluginsTab {
  id: string;
  kind: "plugins";
}

export type DesktopTab = ConversationTab | BrowserTab | SettingsTab | ComputeTab | PluginsTab;
export interface DesktopTabState {
  tabs: readonly DesktopTab[];
  activeId: string;
  closed: readonly DesktopTab[];
  history: readonly string[];
  historyIndex: number;
}

function compactHistory(entries: readonly string[], activeId: string): string[] {
  const history: string[] = [];
  for (const entry of entries) {
    if (history.at(-1) !== entry) history.push(entry);
  }
  if (history.at(-1) !== activeId) history.push(activeId);
  return history;
}

/** View history only: closing a tab never sends a command to the agent runtime. */
export class DesktopTabs {
  private readonly listeners = new Set<() => void>();
  private state: DesktopTabState;
  private temporaryWorkspaces = new Set<string>();

  constructor(
    private readonly makeId: () => string = () => crypto.randomUUID(),
    restored?: Pick<DesktopTabState, "tabs" | "activeId">,
  ) {
    const tabs = restored?.tabs.length ? [...restored.tabs] : [this.conversation(null)];
    const activeId =
      restored?.activeId && tabs.some((tab) => tab.id === restored.activeId)
        ? restored.activeId
        : tabs[0]!.id;
    this.state = { tabs, activeId, closed: [], history: [activeId], historyIndex: 0 };
  }

  getSnapshot = () => this.state;
  get activeTab() {
    return this.state.tabs.find((tab) => tab.id === this.state.activeId)!;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(next: DesktopTabState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  select(id: string) {
    if (id === this.state.activeId || !this.state.tabs.some((tab) => tab.id === id)) return;
    const history = [...this.state.history.slice(0, this.state.historyIndex + 1), id];
    this.publish({ ...this.state, activeId: id, history, historyIndex: history.length - 1 });
  }

  private add(tab: DesktopTab) {
    const history = [...this.state.history.slice(0, this.state.historyIndex + 1), tab.id];
    this.publish({
      ...this.state,
      tabs: [...this.state.tabs, tab],
      activeId: tab.id,
      history,
      historyIndex: history.length - 1,
    });
    return tab.id;
  }

  private conversation(workspaceId: string | null): ConversationTab {
    return { id: this.makeId(), kind: "conversation", workspaceId, draft: "" };
  }

  newConversation(workspaceId?: string | null) {
    const context =
      this.activeTab.kind === "conversation"
        ? this.activeTab
        : this.state.history
            .slice(0, this.state.historyIndex + 1)
            .toReversed()
            .map((id) => this.state.tabs.find((tab) => tab.id === id))
            .find((tab) => tab?.kind === "conversation");
    const selected =
      workspaceId === undefined
        ? context?.projectless || this.temporaryWorkspaces.has(context?.workspaceId ?? "")
          ? null
          : (context?.workspaceId ?? null)
        : workspaceId;
    const environment: ComposerEnvironment = selected
      ? isCloudId(selected)
        ? "cloud"
        : "local"
      : workspaceId === undefined
        ? context &&
          (isCloudId(context.threadId ?? context.workspaceId) || context.environment === "cloud")
          ? "cloud"
          : context?.environment === "ssh"
            ? "ssh"
            : "local"
        : "local";
    const inheritedSsh =
      environment === "ssh" && workspaceId === undefined ? context?.ssh : undefined;
    const matches = (tab: DesktopTab) =>
      tab.kind === "conversation" &&
      !tab.threadId &&
      tab.workspaceId === selected &&
      (isCloudId(tab.workspaceId) ? "cloud" : (tab.environment ?? "local")) === environment &&
      sshBindingEquals(tab.ssh, inheritedSsh);
    const active = this.activeTab;
    const existing = matches(active) ? active : this.state.tabs.find(matches);
    if (existing) {
      this.select(existing.id);
      return existing.id;
    }
    return this.add({
      ...this.conversation(selected),
      environment,
      ...(inheritedSsh ? { ssh: inheritedSsh } : {}),
    });
  }

  openThread(threadId: string, workspaceId: string) {
    const existing = this.state.tabs.find(
      (tab) => tab.kind === "conversation" && tab.threadId === threadId,
    );
    if (existing) {
      this.select(existing.id);
      return existing.id;
    }
    // Reuse the initial empty draft when opening saved work.
    const active = this.activeTab;
    if (
      active.kind === "conversation" &&
      !active.threadId &&
      !active.draft &&
      !active.workspaceId
    ) {
      this.updateConversation(active.id, { threadId, workspaceId });
      return active.id;
    }
    return this.add({ id: this.makeId(), kind: "conversation", threadId, workspaceId, draft: "" });
  }

  newBrowser(url = "") {
    return this.add({ id: this.makeId(), kind: "browser", url, title: "" });
  }

  /** List a page an agent opened, without leaving what the user is looking at. */
  addBackgroundBrowser(id: string, url: string) {
    if (this.state.tabs.some((tab) => tab.id === id)) return;
    this.publish({
      ...this.state,
      tabs: [...this.state.tabs, { id, kind: "browser", url, title: "" }],
    });
  }

  openSettings(category?: string) {
    const existing = this.state.tabs.find((tab) => tab.kind === "settings");
    if (existing) {
      if (category)
        this.update(existing.id, (tab) => ({
          ...tab,
          category,
          categoryRevision: (existing.categoryRevision ?? 0) + 1,
        }));
      this.select(existing.id);
    } else this.add({ id: this.makeId(), kind: "settings", ...(category ? { category } : {}) });
  }

  openCompute() {
    const existing = this.state.tabs.find((tab) => tab.kind === "compute");
    if (existing) this.select(existing.id);
    else this.add({ id: this.makeId(), kind: "compute" });
  }

  openPlugins() {
    const existing = this.state.tabs.find((tab) => tab.kind === "plugins");
    if (existing) this.select(existing.id);
    else this.add({ id: this.makeId(), kind: "plugins" });
  }

  updateConversation(id: string, change: Partial<Omit<ConversationTab, "id" | "kind">>) {
    this.update(id, (tab) => {
      if (tab.kind !== "conversation") return tab;
      const next = { ...tab, ...change };
      return next.threadId === tab.threadId &&
        next.workspaceId === tab.workspaceId &&
        next.environment === tab.environment &&
        sshBindingEquals(next.ssh, tab.ssh) &&
        next.projectless === tab.projectless &&
        next.sandboxMode === tab.sandboxMode &&
        next.draft === tab.draft
        ? tab
        : next;
    });
  }

  updateBrowser(id: string, change: Pick<BrowserTab, "url" | "title">) {
    this.update(id, (tab) =>
      tab.kind !== "browser" || (tab.url === change.url && tab.title === change.title)
        ? tab
        : { ...tab, ...change },
    );
  }

  private update(id: string, change: (tab: DesktopTab) => DesktopTab) {
    // Late admission can bind a closed draft, but cannot reopen it or steal focus.
    const key = this.state.tabs.some((tab) => tab.id === id) ? "tabs" : "closed";
    const current = this.state[key];
    const tab = current.find((tab) => tab.id === id);
    if (!tab) return;
    const next = change(tab);
    if (next !== tab)
      this.publish({
        ...this.state,
        [key]: current.map((entry) => (entry === tab ? next : entry)),
      });
  }

  close(id: string) {
    const index = this.state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const closed = [...this.state.closed, this.state.tabs[index]!].slice(-20);
    const tabs = this.state.tabs.filter((tab) => tab.id !== id);
    if (!tabs.length) tabs.push(this.conversation(null));
    const activeId =
      id === this.state.activeId ? tabs[Math.min(index, tabs.length - 1)]!.id : this.state.activeId;
    const history = compactHistory(
      this.state.history.filter((entry) => entry !== id),
      activeId,
    );
    this.publish({ tabs, closed, activeId, history, historyIndex: history.length - 1 });
  }

  /** Closes every open tab except `id`, preserving all closed tabs in the reopen stack. */
  closeOthers(id: string) {
    const target = this.state.tabs.find((tab) => tab.id === id);
    if (!target || this.state.tabs.length <= 1) return;
    const removed = this.state.tabs.filter((tab) => tab.id !== id);
    const closed = [...this.state.closed, ...removed].slice(-20);
    this.publish({
      tabs: [target],
      closed,
      activeId: target.id,
      history: [target.id],
      historyIndex: 0,
    });
  }

  /** Closes all tabs positioned to the right of `id`, preserving them in the reopen stack. */
  closeToRight(id: string) {
    const index = this.state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0 || index >= this.state.tabs.length - 1) return;
    const removed = this.state.tabs.slice(index + 1);
    const removedIds = new Set(removed.map((tab) => tab.id));
    const tabs = this.state.tabs.slice(0, index + 1);
    const closed = [...this.state.closed, ...removed].slice(-20);
    const activeId = removedIds.has(this.state.activeId) ? tabs[index]!.id : this.state.activeId;
    const history = compactHistory(
      this.state.history.filter((entry) => !removedIds.has(entry)),
      activeId,
    );
    this.publish({ tabs, closed, activeId, history, historyIndex: history.length - 1 });
  }

  /** Catalog updates remove deleted conversations from both open and recently closed tabs. */
  reconcileThreads(
    threads: readonly { id: string; workspaceId: string }[],
    workspaces?: readonly WorkspaceMetadata[],
  ) {
    if (workspaces)
      this.temporaryWorkspaces = new Set(
        workspaces.filter((value) => value.kind === "temporary").map((value) => value.id),
      );
    const catalog = new Map(threads.map((thread) => [thread.id, thread]));
    for (const tab of this.state.tabs) {
      if (tab.kind !== "conversation" || !tab.threadId) continue;
      const thread = catalog.get(tab.threadId);
      if (!thread) this.close(tab.id);
      else this.updateConversation(tab.id, { workspaceId: thread.workspaceId });
    }
    const closed = this.state.closed.filter(
      (tab) => tab.kind !== "conversation" || !tab.threadId || catalog.has(tab.threadId),
    );
    if (closed.length !== this.state.closed.length) this.publish({ ...this.state, closed });
  }

  reopen() {
    const tab = this.state.closed.at(-1);
    if (!tab) return;
    this.publish({ ...this.state, closed: this.state.closed.slice(0, -1) });
    const duplicate = this.state.tabs.find(
      (open) =>
        open.id === tab.id ||
        (tab.kind === "settings" && open.kind === "settings") ||
        (tab.kind === "compute" && open.kind === "compute") ||
        (tab.kind === "plugins" && open.kind === "plugins") ||
        (tab.kind === "conversation" &&
          tab.threadId &&
          open.kind === "conversation" &&
          open.threadId === tab.threadId),
    );
    if (duplicate) this.select(duplicate.id);
    else this.add(tab);
  }

  navigate(offset: -1 | 1) {
    const index = this.state.historyIndex + offset;
    const id = this.state.history[index];
    if (id) this.publish({ ...this.state, activeId: id, historyIndex: index });
  }

  cycle(offset: -1 | 1) {
    const index = this.state.tabs.findIndex((tab) => tab.id === this.state.activeId);
    this.select(
      this.state.tabs[(index + offset + this.state.tabs.length) % this.state.tabs.length]!.id,
    );
  }

  move(id: string, targetId: string) {
    const from = this.state.tabs.findIndex((tab) => tab.id === id);
    const to = this.state.tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const tabs = [...this.state.tabs];
    tabs.splice(to, 0, tabs.splice(from, 1)[0]!);
    this.publish({ ...this.state, tabs });
  }
}
