import { describe, expect, it } from "vite-plus/test";
import {
  normalizeColabSessionName,
  parseColabCreatedSessionName,
  parseColabSessions,
  parseColabUsage,
  parseColabVersion,
  stripColabNoise,
} from "../src/colab/parser.ts";

describe("colab parser", () => {
  it("strips update check banners and ANSI sequences", () => {
    const raw = [
      "\u001B[33m[colab] A new version of Colab CLI is available: 0.8.1 (current: 0.8.0)\u001B[0m",
      "[colab] Run 'colab update' to update.",
      '[colab] To silence this check, set "enable_update_check": false in ~/.config/colab-cli/settings.json',
      "",
      "Version: 0.8.0",
    ].join("\n");
    expect(stripColabNoise(raw)).toBe("Version: 0.8.0");
    expect(parseColabVersion(raw)).toBe("0.8.0");
  });

  it("parses key-value usage output and calculates estimated hours", () => {
    const raw = [
      "[colab] A new version of Colab CLI is available: 0.8.1 (current: 0.8.0)",
      "Compute units balance: 142.5",
      "Usage rate: 1.9 CU/hr",
    ].join("\n");
    const usage = parseColabUsage(raw, 1000);
    expect(usage.balance).toBe(142.5);
    expect(usage.burnRatePerHour).toBe(1.9);
    expect(usage.estimatedHoursRemaining).toBe(75);
    expect(usage.currencyLabel).toBe("CU");
    expect(usage.checkedAt).toBe(1000);
  });

  it("parses JSON usage output", () => {
    const usage = parseColabUsage(JSON.stringify({ balance: 88.25, burnRate: 2.5 }), 2000);
    expect(usage.balance).toBe(88.25);
    expect(usage.burnRatePerHour).toBe(2.5);
    expect(usage.estimatedHoursRemaining).toBe(35.3);
  });

  it("parses empty sessions output", () => {
    expect(parseColabSessions("No active sessions.", "acc-1")).toEqual([]);
    expect(parseColabSessions("[]", "acc-1")).toEqual([]);
    expect(parseColabSessions("", "acc-1")).toEqual([]);
  });

  it("parses box-drawing table session listings", () => {
    const table = [
      "┌───────────┬──────────┬──────────┬─────────┐",
      "│ Session   │ Hardware │ Shape    │ Status  │",
      "├───────────┼──────────┼──────────┼─────────┤",
      "│ train-gpu │ A100     │ High-RAM │ Running │",
      "│ notebook1 │ CPU      │ Standard │ Idle    │",
      "└───────────┴──────────┴──────────┴─────────┘",
    ].join("\n");
    const sessions = parseColabSessions(table, "acc-1");
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      id: "acc-1:train-gpu",
      name: "train-gpu",
      status: "running",
      accelerator: { kind: "gpu", variant: "A100", highMem: true },
      machineShape: "High-RAM",
    });
    expect(sessions[1]).toMatchObject({
      id: "acc-1:notebook1",
      name: "notebook1",
      status: "running",
      accelerator: { kind: "cpu" },
    });
  });

  it("parses JSON session listings", () => {
    const raw = JSON.stringify([
      {
        name: "eval-t4",
        gpu: "T4",
        status: "running",
        url: "https://colab.research.google.com/drive/1",
      },
    ]);
    const sessions = parseColabSessions(raw, "acc-1");
    expect(sessions).toEqual([
      {
        id: "acc-1:eval-t4",
        name: "eval-t4",
        provider: "colab",
        accountId: "acc-1",
        status: "running",
        accelerator: { kind: "gpu", variant: "T4" },
        machineShape: undefined,
        url: "https://colab.research.google.com/drive/1",
      },
    ]);
  });

  it("parses real google-colab-cli 0.8 bracketed session lines and usage output", () => {
    const usageRaw = [
      "Current balance: 806.05 compute units",
      "Usage rate: 2.73/hr",
      "Active assignments: 1",
    ].join("\n");
    const usage = parseColabUsage(usageRaw, 3000);
    expect(usage.balance).toBe(806.05);
    expect(usage.burnRatePerHour).toBe(2.73);
    expect(usage.estimatedHoursRemaining).toBe(295.26);

    const sessionsRaw =
      "[svp-challenge] gpu-l4-s-ut-usw4c0-299yysqmcx8al | Hardware: L4 | Shape: Standard | Variant: GPU";
    const sessions = parseColabSessions(sessionsRaw, "colab-default");
    expect(sessions).toEqual([
      {
        id: "colab-default:svp-challenge",
        name: "svp-challenge",
        endpoint: "gpu-l4-s-ut-usw4c0-299yysqmcx8al",
        provider: "colab",
        accountId: "colab-default",
        status: "running",
        accelerator: { kind: "gpu", variant: "L4" },
        machineShape: "Standard",
        rawText: sessionsRaw,
      },
    ]);

    expect(normalizeColabSessionName(sessionsRaw)).toBe("svp-challenge");
    expect(normalizeColabSessionName("colab-default:svp-challenge")).toBe("svp-challenge");
    expect(normalizeColabSessionName(`colab-default:${sessionsRaw}`)).toBe("svp-challenge");
  });

  it("parses created session name with fallback", () => {
    expect(parseColabCreatedSessionName("Session 'train-1' created.", "fallback")).toBe("train-1");
    expect(parseColabCreatedSessionName("Created a new runtime", "my-session")).toBe("my-session");
  });

  it("does not misclassify non-empty JSON sessions containing embedded empty arrays as empty, and handles {sessions:[]} and string JSON usage", () => {
    const withEmptyTags = JSON.stringify([
      { name: "train-1", gpu: "T4", status: "running", tags: [] },
    ]);
    const parsed = parseColabSessions(withEmptyTags, "acc-1");
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ name: "train-1", status: "running" });

    const wrapped = JSON.stringify({
      sessions: [{ name: "eval-2", gpu: "L4", status: "running", ports: [] }],
    });
    expect(parseColabSessions(wrapped, "acc-1")).toHaveLength(1);
    expect(parseColabSessions(JSON.stringify({ sessions: [] }), "acc-1")).toEqual([]);

    const usage = parseColabUsage(JSON.stringify({ balance: "42.5", burnRate: "1.25" }), 4000);
    expect(usage.balance).toBe(42.5);
    expect(usage.burnRatePerHour).toBe(1.25);
    expect(usage.estimatedHoursRemaining).toBe(34);
  });
});
