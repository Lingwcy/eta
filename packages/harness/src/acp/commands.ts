import type { HarnessCommand } from "../types.ts";
import { objects, string } from "./peer.ts";

const MAX_COMMANDS = 500;
const MAX_DESCRIPTION = 200;

/** Reads `availableCommands`. Skill descriptions can run to a page; a menu row needs one line. */
export function parseCommands(value: unknown): HarnessCommand[] {
  const commands = new Map<string, HarnessCommand>();
  for (const item of objects(value)) {
    const name = string(item.name)?.trim().replace(/^\//, "");
    if (!name || /\s/.test(name) || commands.has(name)) continue;
    const description = (string(item.description) ?? "").replace(/\s+/g, " ").trim();
    commands.set(name, { name, description: description.slice(0, MAX_DESCRIPTION) });
    if (commands.size === MAX_COMMANDS) break;
  }
  return [...commands.values()];
}
