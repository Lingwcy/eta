import { groupFor, rootGroup, type BotLibrary, type BotThread } from "../bot/contracts.ts";
import type { AppMessages } from "../i18n/messages.ts";

export type Filter = "threads" | "running" | "archived";

export function destinations(library: BotLibrary, m: AppMessages) {
  const names = new Map(library.projects.map((project) => [project.id, project.name]));
  return library.workspaces.flatMap(({ id, kind, projectId, cwd }) => {
    if (kind === "temporary") return [];
    if (id === rootGroup.id) return [{ id, name: m.desktop.root }];
    const project = (projectId && names.get(projectId)) || m.sidebar.projectFallback;
    const folder = cwd.split(/[\\/]/).filter(Boolean).at(-1);
    const name =
      kind === "worktree"
        ? project + (folder ? ` · ${folder}` : m.sidebar.worktreeSuffix)
        : project;
    return [{ id, name }];
  });
}

export function conversationSections(
  library: BotLibrary,
  desktop: boolean,
  m: AppMessages,
  filter: Filter,
  query: string,
  scope?: string,
) {
  const needle = query.trim().toLowerCase();
  const groups = new Map(
    destinations(library, m).map(({ id, name }) => [id, { id, name, data: [] as BotThread[] }]),
  );
  for (const thread of library.threads) {
    if ((filter === "archived") !== (thread.archivedAt !== undefined)) continue;
    if (filter === "running" && !thread.running) continue;
    const id = desktop ? groupFor(library, thread.workspaceId, thread) : thread.workspaceId;
    if (!id || (scope && scope !== id)) continue;
    const group = groups.get(id);
    if (
      !group ||
      (needle &&
        !group.name.toLowerCase().includes(needle) &&
        !(thread.title || m.sidebar.untitledThread).toLowerCase().includes(needle))
    )
      continue;
    group.data.push(thread);
  }
  const sections = [...groups.values()].filter((group) => group.data.length);
  for (const group of sections) group.data.sort((a, b) => b.createdAt - a.createdAt);
  return sections.sort(
    (a, b) =>
      Number(a.id === rootGroup.id) - Number(b.id === rootGroup.id) ||
      b.data[0]!.createdAt - a.data[0]!.createdAt,
  );
}

export function age(timestamp: number, labels: AppMessages["navigation"], now = Date.now()) {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return labels.now;
  if (minutes < 60) return minutes + labels.minutes;
  if (minutes < 1440) return Math.floor(minutes / 60) + labels.hours;
  return Math.floor(minutes / 1440) + labels.days;
}
