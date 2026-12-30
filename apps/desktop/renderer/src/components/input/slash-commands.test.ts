import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { i18n } from "@/i18n";
import { buildSlashCommands, filterSlashCommands } from "./slash-commands";

let previousLanguage: string;

beforeEach(async () => {
  previousLanguage = i18n.language;
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage(previousLanguage);
});

describe("buildSlashCommands", () => {
  test("gates compact disabled state, diff visibility, and stop visibility", () => {
    const draftCommands = buildSlashCommands({
      threadId: null,
      isRunning: false,
      diffAvailable: false,
      hasStop: true,
    });
    expect(draftCommands.find((cmd) => cmd.command === "compact")?.disabled).toBe(true);
    expect(draftCommands.find((cmd) => cmd.command === "diff")).toBeUndefined();
    expect(draftCommands.find((cmd) => cmd.command === "stop")).toBeUndefined();

    const activeCommands = buildSlashCommands({
      threadId: "thread-1",
      isRunning: true,
      diffAvailable: true,
      hasStop: true,
    });
    expect(activeCommands.find((cmd) => cmd.command === "compact")?.disabled).toBe(true);
    expect(activeCommands.find((cmd) => cmd.command === "diff")).toBeDefined();
    expect(activeCommands.find((cmd) => cmd.command === "stop")).toBeDefined();

    const idleThreadCommands = buildSlashCommands({
      threadId: "thread-1",
      isRunning: false,
      diffAvailable: true,
      hasStop: true,
    });
    expect(idleThreadCommands.find((cmd) => cmd.command === "compact")?.disabled).toBe(false);
    expect(idleThreadCommands.find((cmd) => cmd.command === "stop")).toBeUndefined();
  });

  test("lists agent commands after Eta's own, which win a shared name, and before skills", () => {
    const items = buildSlashCommands({
      threadId: "thread-1",
      isRunning: false,
      diffAvailable: false,
      hasCompact: true,
      agentCommands: [
        { name: "compact", description: "" },
        { name: "swarm", description: "Start a team" },
        { name: "readme", description: "" },
      ],
      skills: [
        { id: "readme", name: "readme", description: "", enabled: true },
        { id: "swarm-notes", name: "swarm-notes", description: "", enabled: true },
      ],
    });
    expect(items.filter((item) => item.command === "compact")).toHaveLength(1);
    expect(items.filter((item) => item.command === "readme").map((item) => item.section)).toEqual([
      "agent",
    ]);
    expect(filterSlashCommands(items, "swarm").map((item) => item.id)).toEqual([
      "agent:swarm",
      "skill:swarm-notes",
    ]);
  });

  test("includes enabled skills in skills section and omits disabled skills", () => {
    const items = buildSlashCommands({
      threadId: "thread-1",
      skills: [
        { id: "1", name: "better-readme", description: "Audit and rewrite README", enabled: true },
        { id: "2", name: "hidden-skill", description: "Disabled skill", enabled: false },
      ],
    });
    const skills = items.filter((item) => item.section === "skills");
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      command: "better-readme",
      skillName: "better-readme",
      description: "Audit and rewrite README",
    });
  });
});

describe("filterSlashCommands", () => {
  test("filters by command id, bilingual aliases, localized labels, and description", async () => {
    const items = buildSlashCommands({
      threadId: "thread-1",
      diffAvailable: true,
      skills: [{ id: "1", name: "better-readme", description: "Audit README docs", enabled: true }],
    });

    expect(filterSlashCommands(items, "term").map((item) => item.command)).toEqual(["terminal"]);
    expect(filterSlashCommands(items, "终端").map((item) => item.command)).toEqual(["terminal"]);
    expect(filterSlashCommands(items, "audit").map((item) => item.command)).toEqual([
      "better-readme",
    ]);
    expect(filterSlashCommands(items, "free context").map((item) => item.command)).toEqual([
      "compact",
    ]);

    await i18n.changeLanguage("zh-CN");
    const zhItems = buildSlashCommands({ threadId: "thread-1", diffAvailable: true });
    expect(filterSlashCommands(zhItems, "压缩").map((item) => item.command)).toEqual(["compact"]);
    expect(filterSlashCommands(zhItems, "代码差异").map((item) => item.command)).toEqual(["diff"]);
  });
});
