// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Usage } from "@earendil-works/pi-ai";
import { currentFormatLocale, i18n } from "@/i18n";
import { MessageFooter, formatTaskDuration, type MessageForkAction } from "./message-footer";

const zeroUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const sampleUsage: Usage = {
  input: 1200,
  output: 340,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 1540,
  cost: { input: 0.002, output: 0.003, cacheRead: 0, cacheWrite: 0, total: 0.005 },
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

test("formatTaskDuration renders compact elapsed times across scales", () => {
  expect(formatTaskDuration(-1)).toBeUndefined();
  expect(formatTaskDuration(40)).toBe("<1s");
  expect(formatTaskDuration(2450)).toBe("2.5s");
  expect(formatTaskDuration(14_200)).toBe("14s");
  expect(formatTaskDuration(83_000)).toBe("1m 23s");
  expect(formatTaskDuration(120_000)).toBe("2m");
  expect(formatTaskDuration(3_900_000)).toBe("1h 5m");
  expect(formatTaskDuration(7_200_000)).toBe("2h");
});

test("MessageFooter renders elapsed time, copies text, and opens the real fork popover menu", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const gitRepository = vi.fn(async () => ({
    workspaceId: "ws-1",
    status: "ready" as const,
    root: "/repo",
    head: { kind: "branch" as const, name: "main", sha: "abcdef123456" },
    changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
  }));
  vi.stubGlobal("eta", { gitRepository });

  const onFork = vi.fn(async () => {});
  const fork: MessageForkAction = {
    workspaceId: "ws-1",
    projectId: "proj-1",
    isSsh: false,
    onFork,
  };

  await act(async () => {
    root.render(
      createElement(MessageFooter, {
        text: "Final answer text",
        usage: sampleUsage,
        durationMs: 83_000,
        completedAt: Date.UTC(2026, 11, 28, 10, 30),
        entryId: 42,
        fork,
      }),
    );
  });

  // Displays elapsed task duration alongside token usage.
  expect(container.textContent).toContain("1m 23s");
  expect(container.textContent).toContain(
    new Intl.NumberFormat(currentFormatLocale(), {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(sampleUsage.input),
  );

  // Copy button copies response text.
  const copyButton = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${i18n.t("chat:messageFooter.copy")}"]`,
  );
  expect(copyButton).not.toBeNull();
  await act(async () => {
    copyButton!.click();
  });
  expect(writeText).toHaveBeenCalledWith("Final answer text");

  // Open Fork popover and trigger "Fork in new Git worktree".
  const forkTrigger = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${i18n.t("chat:messageFooter.forkConversation")}"]`,
  );
  expect(forkTrigger).not.toBeNull();
  await act(async () => {
    forkTrigger!.click();
  });

  const currentFolderButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === i18n.t("chat:messageFooter.forkInCurrentFolder"),
  );
  const newWorktreeButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === i18n.t("chat:messageFooter.forkInNewWorktree"),
  );
  expect(currentFolderButton).toBeDefined();
  expect(newWorktreeButton).toBeDefined();
  expect(gitRepository).toHaveBeenCalledWith("ws-1");
  expect(newWorktreeButton!.disabled).toBe(false);

  await act(async () => {
    newWorktreeButton!.click();
  });
  expect(onFork).toHaveBeenCalledWith("worktree", 42);

  // Reopen and trigger "Fork in current folder".
  await act(async () => {
    forkTrigger!.click();
  });
  const currentAgain = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === i18n.t("chat:messageFooter.forkInCurrentFolder"),
  );
  await act(async () => {
    currentAgain!.click();
  });
  expect(onFork).toHaveBeenCalledWith("current", 42);
});

test("MessageFooter disables worktree fork when repository is not a Git repo", async () => {
  const gitRepository = vi.fn(async () => ({
    workspaceId: "ws-plain",
    status: "not-repository" as const,
  }));
  vi.stubGlobal("eta", { gitRepository });

  const onFork = vi.fn(async () => {});
  await act(async () => {
    root.render(
      createElement(MessageFooter, {
        text: "Answer",
        usage: zeroUsage,
        entryId: 7,
        fork: {
          workspaceId: "ws-plain",
          projectId: "proj-plain",
          onFork,
        },
      }),
    );
  });

  const forkTrigger = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${i18n.t("chat:messageFooter.forkConversation")}"]`,
  );
  await act(async () => {
    forkTrigger!.click();
  });

  const newWorktreeButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === i18n.t("chat:messageFooter.forkInNewWorktree"),
  );
  expect(newWorktreeButton).toBeDefined();
  expect(newWorktreeButton!.disabled).toBe(true);
  expect(newWorktreeButton!.title).toBe(i18n.t("chat:messageFooter.worktreeUnavailableNotGit"));
});
