import type { HarnessCommand } from "@eta/harness/types";
import { t } from "@/i18n";

export type BuiltinSlashCommandId =
  | "compact"
  | "new"
  | "terminal"
  | "diff"
  | "skills"
  | "clear"
  | "stop";

export interface SlashSkillEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled?: boolean;
}

export interface SlashCommandItem {
  readonly id: string;
  readonly command: string;
  readonly section: "commands" | "agent" | "skills";
  readonly label: string;
  readonly description: string;
  readonly aliases: readonly string[];
  readonly disabled?: boolean;
  readonly builtinId?: BuiltinSlashCommandId;
  readonly skillName?: string;
}

export interface SlashCommandContext {
  readonly threadId?: string | null;
  readonly isRunning?: boolean;
  readonly diffAvailable?: boolean;
  readonly hasCompact?: boolean;
  readonly hasNewChat?: boolean;
  readonly hasTerminal?: boolean;
  readonly hasDiff?: boolean;
  readonly hasSkills?: boolean;
  readonly hasStop?: boolean;
  /** Commands the selected local agent runs itself. */
  readonly agentCommands?: readonly HarnessCommand[];
  readonly skills?: readonly SlashSkillEntry[];
}

/**
 * Builds the ordered list of built-in zero-arg slash commands and enabled skill commands
 * for the current composer context.
 */
export function buildSlashCommands(context: SlashCommandContext = {}): SlashCommandItem[] {
  const {
    threadId,
    isRunning = false,
    diffAvailable = false,
    hasCompact = true,
    hasNewChat = true,
    hasTerminal = true,
    hasDiff = true,
    hasSkills = true,
    hasStop = false,
    agentCommands = [],
    skills = [],
  } = context;

  const items: SlashCommandItem[] = [];

  if (isRunning && hasStop) {
    items.push({
      id: "builtin:stop",
      command: "stop",
      section: "commands",
      label: t("chat:slashCommands.stop.label"),
      description: t("chat:slashCommands.stop.description"),
      aliases: ["停止", "abort", "cancel"],
      builtinId: "stop",
    });
  }

  if (hasCompact) {
    items.push({
      id: "builtin:compact",
      command: "compact",
      section: "commands",
      label: t("chat:slashCommands.compact.label"),
      description: t("chat:slashCommands.compact.description"),
      aliases: ["压缩", "summarize", "context"],
      disabled: !threadId || isRunning,
      builtinId: "compact",
    });
  }

  if (hasNewChat) {
    items.push({
      id: "builtin:new",
      command: "new",
      section: "commands",
      label: t("chat:slashCommands.new.label"),
      description: t("chat:slashCommands.new.description"),
      aliases: ["新建", "新聊天", "chat"],
      builtinId: "new",
    });
  }

  if (hasTerminal) {
    items.push({
      id: "builtin:terminal",
      command: "terminal",
      section: "commands",
      label: t("chat:slashCommands.terminal.label"),
      description: t("chat:slashCommands.terminal.description"),
      aliases: ["终端", "term", "shell"],
      builtinId: "terminal",
    });
  }

  if (hasDiff && diffAvailable) {
    items.push({
      id: "builtin:diff",
      command: "diff",
      section: "commands",
      label: t("chat:slashCommands.diff.label"),
      description: t("chat:slashCommands.diff.description"),
      aliases: ["差异", "changes", "git"],
      builtinId: "diff",
    });
  }

  if (hasSkills) {
    items.push({
      id: "builtin:skills",
      command: "skills",
      section: "commands",
      label: t("chat:slashCommands.skills.label"),
      description: t("chat:slashCommands.skills.description"),
      aliases: ["技能", "skill"],
      builtinId: "skills",
    });
  }

  items.push({
    id: "builtin:clear",
    command: "clear",
    section: "commands",
    label: t("chat:slashCommands.clear.label"),
    description: t("chat:slashCommands.clear.description"),
    aliases: ["清空", "clean", "reset"],
    builtinId: "clear",
  });

  const native = new Set<string>();
  for (const { name, description } of agentCommands) {
    // Eta's own command of that name keeps its meaning.
    if (items.some((item) => item.command === name)) continue;
    native.add(name);
    items.push({
      id: `agent:${name}`,
      command: name,
      section: "agent",
      label: name,
      description,
      aliases: [],
    });
  }

  for (const skill of skills) {
    // An agent lists the skills it shares with Eta as commands of its own.
    if (skill.enabled === false || native.has(skill.name)) continue;
    items.push({
      id: `skill:${skill.id}`,
      command: skill.name,
      section: "skills",
      label: skill.name,
      description: skill.description,
      aliases: [],
      skillName: skill.name,
    });
  }

  return items;
}

const sections: readonly SlashCommandItem["section"][] = ["commands", "agent", "skills"];

function matchScore(item: SlashCommandItem, normalizedQuery: string): number {
  const command = item.command.toLocaleLowerCase();
  if (command === normalizedQuery) return 0;
  if (command.startsWith(normalizedQuery)) return 1;
  if (command.includes(normalizedQuery)) return 2;

  for (const alias of item.aliases) {
    const lower = alias.toLocaleLowerCase();
    if (lower === normalizedQuery || lower.startsWith(normalizedQuery)) return 3;
    if (lower.includes(normalizedQuery)) return 4;
  }

  const label = item.label.toLocaleLowerCase();
  if (label.startsWith(normalizedQuery)) return 3;
  if (label.includes(normalizedQuery)) return 4;

  const description = item.description.toLocaleLowerCase();
  if (description.includes(normalizedQuery)) return 5;

  return -1;
}

/**
 * Filters slash commands by command id, aliases, localized label, or description,
 * preserving section grouping (`commands`, then `agent`, then `skills`).
 */
export function filterSlashCommands(
  items: readonly SlashCommandItem[],
  query: string,
): SlashCommandItem[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [...items];

  const scored = items
    .map((item, index) => ({ item, index, score: matchScore(item, normalized) }))
    .filter((entry) => entry.score >= 0);

  scored.sort((a, b) => {
    if (a.item.section !== b.item.section) {
      return sections.indexOf(a.item.section) - sections.indexOf(b.item.section);
    }
    if (a.score !== b.score) return a.score - b.score;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.item);
}
