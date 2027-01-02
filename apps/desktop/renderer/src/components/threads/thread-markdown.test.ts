// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { serializeComposerPrompt } from "../../../../src/shared/composer-context.ts";
import { useDesktopLibrary } from "@/agent/use-desktop-library";
import { i18n } from "@/i18n";
import { ThreadActionsProvider, ThreadContextMenu } from "./thread-actions";
import {
  MAX_EXPORT_TOOL_OUTPUT_CHARS,
  buildThreadMarkdownFilename,
  formatThreadAsMarkdown,
} from "./thread-markdown";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  vi.unstubAllGlobals();
  await i18n.changeLanguage("zh-CN");
});

test("buildThreadMarkdownFilename produces safe filenames and falls back to thread ID", () => {
  expect(buildThreadMarkdownFilename("Fix <auth>: login?", "thread-123")).toBe("Fix-auth-login.md");
  expect(buildThreadMarkdownFilename("notes.md", "thread-123")).toBe("notes.md");
  expect(buildThreadMarkdownFilename("   ", "bot:abc_42")).toBe("chat-botabc_42.md");
  expect(buildThreadMarkdownFilename("..", "thread-123")).toBe("chat-thread-123.md");
  expect(buildThreadMarkdownFilename(".hidden.", "thread-123")).toBe("hidden.md");
  expect(buildThreadMarkdownFilename("CON", "thread-123")).toBe("chat-CON.md");
  expect(buildThreadMarkdownFilename("nul.txt", "thread-123")).toBe("chat-nul.txt.md");
  const emojiTitle = `${"a".repeat(79)}😀tail`;
  const emojiFilename = buildThreadMarkdownFilename(emojiTitle, "thread-123");
  expect(emojiFilename).toBe(`${"a".repeat(79)}.md`);
  expect(emojiFilename.isWellFormed()).toBe(true);
});

test("formatThreadAsMarkdown guards out-of-range dates, surrogate truncation, multiline metadata, and backticks in inline code", () => {
  const emojiLog = `${"x".repeat(MAX_EXPORT_TOOL_OUTPUT_CHARS - 1)}😀after`;
  const userPrompt = serializeComposerPrompt("Check file", [
    {
      kind: "file",
      label: "backtick.ts",
      path: "src/`quoted`/app.ts",
      meta: "L1\nL2",
      content: "export {};",
    },
  ]);
  const snapshot: AgentSnapshot = {
    configuration: {
      model: { provider: "acme", modelId: "model`v1" },
      thinkingLevel: "off",
    },
    transcript: [
      {
        id: "u1",
        type: "message",
        message: { role: "user", content: userPrompt, timestamp: 1 },
      },
      {
        id: "a1",
        type: "message",
        message: fauxAssistantMessage(
          [fauxToolCall("bash", { command: "echo hi" }, { id: "c1" })],
          {
            timestamp: 2,
          },
        ),
      },
      {
        id: "r1",
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "bash",
          content: [{ type: "text", text: emojiLog }],
          isError: false,
          timestamp: 3,
        },
      },
    ],
    toolIntents: { c1: "Line one\nLine two" },
    operation: null,
    lastResult: null,
    faulted: false,
  };

  const md = formatThreadAsMarkdown({
    thread: { id: "t-edge", title: "Title\nInjected", createdAt: 9e15 },
    snapshot,
    projectName: "proj\nbreak",
    workspacePath: "/tmp/`work`/repo",
  });

  expect(md).toContain("# Title Injected\n");
  expect(md).toContain("**Project:** proj break");
  expect(md).toContain("**Workspace:** ``/tmp/`work`/repo``");
  expect(md).toContain("**Model:** ``acme/model`v1``");
  expect(md).not.toContain("**Created:**");
  expect(md).toContain("> Attached: ``src/`quoted`/app.ts`` (L1 L2)");
  expect(md).toContain("<summary>Tool: <code>bash</code> — Line one Line two</summary>");
  expect(md.isWellFormed()).toBe(true);
});

test("formatThreadAsMarkdown formats user contexts, media notes, merged assistant steps, safe fences, and truncation", () => {
  const userPrompt = serializeComposerPrompt("Review this patch", [
    {
      kind: "file",
      label: "app.ts",
      path: "src/app.ts",
      meta: "L10-20",
      content: "export const ok = true;",
    },
  ]);

  const hugeLog = "x".repeat(MAX_EXPORT_TOOL_OUTPUT_CHARS + 500);
  const snapshot: AgentSnapshot = {
    configuration: {
      model: { provider: "anthropic", modelId: "claude-sonnet" },
      thinkingLevel: "medium",
    },
    transcript: [
      {
        id: "u1",
        type: "message",
        message: {
          role: "user",
          content: [
            { type: "text", text: userPrompt },
            { type: "image", data: "AA==", mimeType: "image/png" },
            { type: "image", data: "AAAA", mimeType: "video/mp4" },
          ],
          timestamp: 1000,
        },
      },
      {
        id: "a1",
        type: "message",
        message: fauxAssistantMessage(
          [
            { type: "thinking", thinking: "Inspecting diff carefully." },
            fauxToolCall("bash", { command: "git diff" }, { id: "call-1" }),
          ],
          { timestamp: 1001 },
        ),
      },
      {
        id: "r1",
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "bash",
          content: [
            { type: "text", text: "Output with ```ts\ncode\n``` inside" },
            { type: "image", data: "AQ==", mimeType: "image/png" },
          ],
          isError: false,
          timestamp: 1002,
        },
      },
      {
        id: "a2",
        type: "message",
        message: fauxAssistantMessage(
          [
            fauxToolCall("bash", { command: "cat build.log" }, { id: "call-2" }),
            { type: "text", text: "Looks good — ship it." },
          ],
          { timestamp: 1003 },
        ),
      },
      {
        id: "r2",
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "call-2",
          toolName: "bash",
          content: [{ type: "text", text: hugeLog }],
          isError: false,
          timestamp: 1004,
        },
      },
    ],
    toolIntents: { "call-1": "Inspect <git> diff" },
    operation: null,
    lastResult: null,
    faulted: false,
  };

  const md = formatThreadAsMarkdown({
    thread: { id: "t1", title: "Patch review", createdAt: Date.UTC(2027, 0, 2, 12, 0, 0) },
    snapshot,
    projectName: "eta",
    workspacePath: "/repo/eta",
  });

  expect(md).toContain("# Patch review");
  expect(md).toContain("**Project:** eta");
  expect(md).toContain("**Workspace:** `/repo/eta`");
  expect(md).toContain("**Model:** `anthropic/claude-sonnet`");
  expect(md).toContain("**Created:** 2027-01-02T12:00:00.000Z");

  // User turn strips internal envelope and shows tidy context & media markers without raw base64.
  expect(md).toContain("## User\n\nReview this patch");
  expect(md).toContain("> Attached: `src/app.ts` (L10-20)");
  expect(md).toContain("_[Attached image: image/png]_");
  expect(md).toContain("_[Attached video: video/mp4]_");
  expect(md).not.toContain("AA==");

  // Consecutive assistant entries merge under one Assistant heading.
  expect(md.match(/^## Assistant$/gm)).toHaveLength(1);
  expect(md).toContain("<summary>Thinking</summary>\n\nInspecting diff carefully.");
  expect(md).toContain("Inspect &lt;git&gt; diff");
  // Backticks inside output use a 4-backtick outer fence so Markdown never breaks.
  expect(md).toContain("````\nOutput with ```ts\ncode\n``` inside\n````");
  expect(md).toContain("_[1 image returned]_");
  expect(md).toContain("… (truncated)");
  expect(md).toContain("Looks good — ship it.");
});

test("ThreadContextMenu Export submenu triggers copy and save actions for both local and cloud threads", async () => {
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
  await i18n.changeLanguage("en");

  const makeThread = (id: string): ThreadMetadata => ({
    id,
    workspaceId: "ws-1",
    projectId: null,
    title: id,
    createdAt: 1,
    sessionRef: {
      backendId: "eta",
      metadata: {
        id,
        cwd: "/repo",
        path: "/repo/" + id,
        createdAt: 1,
        modifiedAt: 1,
        storageVersion: 1,
      },
    },
  });

  const library: DesktopLibrary = {
    projects: [],
    workspaces: [],
    threads: [makeThread("local-1"), makeThread("bot:cloud-1")],
    models: [],
    providers: [],
    credentials: [],
    settings: { defaultThinkingLevel: "off", locale: "en" },
  };
  vi.stubGlobal("eta", {
    library: async () => library,
    subscribeLibrary: () => () => {},
  });

  const onExportThread = vi.fn();
  function Host() {
    const desktop = useDesktopLibrary();
    return createElement(ThreadActionsProvider, {
      desktop,
      onOverlay: () => {},
      onExportThread,
      children: ["local-1", "bot:cloud-1"].map((id) =>
        createElement(ThreadContextMenu, {
          id,
          key: id,
          children: createElement("button", { id }, id),
        }),
      ),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Host)));

  const flushRaf = () =>
    act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

  const findItem = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === label,
    );

  // Local thread: Export > Copy as Markdown.
  await act(async () => {
    document
      .getElementById("local-1")!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 50, clientY: 50 }),
      );
  });
  await act(async () => findItem("Export")!.click());
  await act(async () => findItem("Copy as Markdown")!.click());
  expect(onExportThread).toHaveBeenLastCalledWith("local-1", "copy");
  await flushRaf();

  // Cloud thread: Export > Save as Markdown… remains available even though Open with is disabled.
  await act(async () => {
    document
      .getElementById("bot:cloud-1")!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 50, clientY: 50 }),
      );
  });
  await act(async () => findItem("Export")!.click());
  await act(async () => findItem("Save as Markdown…")!.click());
  expect(onExportThread).toHaveBeenLastCalledWith("bot:cloud-1", "save");
});
