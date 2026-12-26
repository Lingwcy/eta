// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { HARNESS_TOOL_META_KEY } from "@eta/harness/types";
import { i18n } from "@/i18n";
import { getTools, indexTools, toolsForMessage } from "@/agent/selectors";
import { getChatMessages } from "../chat/chat-messages";
import { ChatMessage } from "../chat/chat-message";
import { TaskList } from "./index";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
});

test.each([false, true])(
  "a compact streamed row keeps its expansion through saving, execution and completion (error: %s)",
  async (isError) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const message = fauxAssistantMessage(
      fauxToolCall(
        "bash",
        { description: "Check task configuration", command: "git status" },
        { id: "call" },
      ),
      { stopReason: "pending" },
    );
    const snapshot: AgentSnapshot = {
      configuration: { model: { provider: "test", modelId: "one" }, thinkingLevel: "off" },
      transcript: [],
      operation: {
        id: "run",
        kind: "run",
        startedAt: 1,
        status: "running",
        fromTipId: null,
        runningTools: [],
        streamingMessage: message,
      },
      toolIntents: { call: "Check task configuration" },
      lastResult: null,
      faulted: false,
    };
    const render = async () =>
      act(async () =>
        root!.render(
          getChatMessages(snapshot).map((entry) =>
            createElement(ChatMessage, {
              key: entry.id,
              message: entry.message,
              tools: toolsForMessage(
                indexTools(getTools(snapshot)),
                message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])),
              ),
              streaming: entry.streaming,
              animate: false,
            }),
          ),
        ),
      );
    const intents = snapshot.toolIntents;
    delete snapshot.toolIntents;
    await render();
    expect(container.textContent).toContain("Preparing bash");
    snapshot.toolIntents = intents;
    await render();
    const trigger = container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(trigger.textContent).toContain("Check task configuration");
    expect(trigger.title).toBe("Preparing bash");
    expect(container.textContent).not.toContain("git status");
    await act(async () => trigger.click());
    expect(container.textContent).toContain("git status");
    expect(container.querySelectorAll("button")).toHaveLength(1);
    // One leading mark: a spinner until the call settles.
    expect(trigger.querySelectorAll("svg, .animate-spin")).toHaveLength(1);
    const viewport = container.querySelector<HTMLElement>('[role="region"]')!;
    expect(viewport).not.toBeNull();
    await act(async () => {
      viewport.scrollTop = 80;
      viewport.dispatchEvent(new Event("scroll"));
    });
    snapshot.transcript = [{ id: "saved", type: "message", message }];
    snapshot.operation!.runningTools = [
      {
        toolCallId: "call",
        toolName: "bash",
        args: message.content[0]!.type === "toolCall" ? message.content[0]!.arguments : {},
        status: "running",
      },
    ];
    await render();
    expect(container.querySelector("button[aria-expanded]")).toBe(trigger);
    expect(container.querySelector('[role="region"]')).toBe(viewport);
    expect(viewport.scrollTop).toBe(80);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("git status");
    snapshot.operation!.runningTools[0]!.status = "waiting";
    await render();
    expect(container.textContent).toContain("Awaiting approval");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    snapshot.transcript.push({
      id: "result",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "call",
        toolName: "bash",
        content: [{ type: "text", text: isError ? "Permission denied" : "working tree clean" }],
        isError,
        timestamp: 2,
      },
    });
    snapshot.operation = null;
    await render();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain(isError ? "Permission denied" : "working tree clean");
    expect(viewport.scrollTop).toBe(80);
    expect(viewport.textContent).toContain(isError ? "Permission denied" : "working tree clean");
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[class*="animate-spin"]')).toBeNull();
  },
);

test("Code mode lists individual calls directly and keeps script failures inspectable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const script = {
    toolCallId: "script",
    toolName: "codemode",
    description: "Overall script summary",
    args: { code: "await tools.read({path:'a.txt'})" },
    status: "settled" as const,
  };
  const read = {
    toolCallId: "script/c1",
    parentToolCallId: "script",
    toolName: "read",
    description: "Read configuration",
    args: { path: "a.txt" },
    status: "settled" as const,
    result: { content: [{ type: "text" as const, text: "line\n".repeat(200) + "Last line" }] },
  };
  await act(async () => root!.render(createElement(TaskList, { tools: [script, read] })));
  expect(container.textContent).not.toContain("Overall script summary");
  const trigger = container.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(trigger.textContent).toBe("Read configuration");
  await act(async () => trigger.click());
  const viewport = container.querySelector<HTMLElement>('[role="region"]')!;
  expect(viewport.textContent).toContain("Last line");
  expect(viewport.className).toContain("overscroll-auto");
  expect(viewport.className).not.toContain("overscroll-contain");
  await act(async () =>
    root!.render(
      createElement(TaskList, {
        tools: [
          {
            ...script,
            isError: true,
            result: { content: [{ type: "text", text: "Script failed after reading" }] },
          },
          read,
        ],
      }),
    ),
  );
  expect(container.querySelectorAll("button[aria-expanded]")).toHaveLength(2);
  expect(container.textContent).toContain("Overall script summary");
  expect(container.querySelectorAll("button[aria-expanded]")[1]).toBe(trigger);
  expect(viewport.textContent).toContain("Last line");
});

test("computer tool displays description and surfaces recorded screenshots at the top by default with preview dialog", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const tools = [
    {
      toolCallId: "computer-1",
      toolName: "computer",
      description: "Check Minecraft game menu",
      args: { description: "Check Minecraft game menu", action: "screenshot" },
      status: "settled" as const,
      result: {
        content: [
          { type: "text" as const, text: '{"frame":{"id":"f1"}}' },
          { type: "image" as const, data: "AA==", mimeType: "image/png" },
        ],
      },
    },
    {
      toolCallId: "codemode-computer",
      toolName: "codemode",
      description: "Inspect game screen in Code mode",
      args: { code: "image((await tools.computer({action:'screenshot'})).image)" },
      status: "settled" as const,
      result: {
        content: [
          { type: "text" as const, text: "captured" },
          { type: "image" as const, data: "AQ==", mimeType: "image/png" },
        ],
        details: { computerImages: ["a".repeat(64)] },
      },
    },
    {
      toolCallId: "read-image",
      toolName: "read",
      description: "Read local asset image",
      args: { path: "icon.png" },
      status: "settled" as const,
      result: {
        content: [{ type: "image" as const, data: "Ag==", mimeType: "image/png" }],
      },
    },
  ];

  await act(async () => root!.render(createElement(TaskList, { tools })));

  const triggers = container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]");
  expect(triggers).toHaveLength(3);
  expect(triggers[0]!.textContent).toBe("Check Minecraft game menu");
  expect(triggers[0]!.getAttribute("aria-expanded")).toBe("false");
  expect(triggers[1]!.textContent).toBe("Inspect game screen in Code mode");
  expect(triggers[1]!.getAttribute("aria-expanded")).toBe("false");
  expect(triggers[2]!.textContent).toBe("Read local asset image");
  expect(triggers[2]!.getAttribute("aria-expanded")).toBe("false");

  // Collapsed state renders computer + codemode-computer screenshots at the top, but keeps read image collapsed.
  const previewBlocks = container.querySelectorAll("[data-computer-screenshots]");
  expect(previewBlocks).toHaveLength(2);
  expect(container.querySelectorAll("img")).toHaveLength(2);
  expect(container.querySelectorAll("img")[0]!.src).toBe("data:image/png;base64,AA==");
  expect(container.querySelectorAll("img")[1]!.src).toBe("data:image/png;base64,AQ==");
  expect(container.textContent).not.toContain('"action": "screenshot"');

  // Clicking the screenshot opens the real preview dialog and close dismisses it.
  const previewButton = previewBlocks[0]!.querySelector<HTMLButtonElement>("button")!;
  await act(async () => previewButton.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.textContent).toContain("Check Minecraft game menu");
  expect(dialog?.querySelector("img")?.src).toBe("data:image/png;base64,AA==");
  const closeButton = dialog!.querySelector<HTMLButtonElement>(
    'button[aria-label="Close screenshot preview"]',
  )!;
  await act(async () => closeButton.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // Expanding the computer tool shows args/text below the screenshot without duplicating the screenshot.
  await act(async () => triggers[0]!.click());
  expect(triggers[0]!.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain('"action": "screenshot"');
  expect(container.textContent).toContain('"frame":{"id":"f1"}');
  expect(container.querySelectorAll("img")).toHaveLength(2);

  // Expanding the non-computer read tool reveals its image inside ToolDetailsPanel.
  await act(async () => triggers[2]!.click());
  expect(container.querySelectorAll("img")).toHaveLength(3);
  expect(container.querySelectorAll("img")[2]!.src).toBe("data:image/png;base64,Ag==");
});

test("external harness native tool calls render as expandable Eta tool cards above final text without leaking metadata", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const streamingMessage = fauxAssistantMessage(
    [
      { type: "thinking", thinking: "Checking desktop directory" },
      fauxToolCall(
        "web",
        {
          query: "arXiv cs.AI",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "search_web",
            status: "settled",
            description: "Search web: arXiv cs.AI",
            output: "Found 8 papers",
          },
        },
        { id: "agy:1" },
      ),
      fauxToolCall(
        "bash",
        {
          command: "ls ~/Desktop",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "run_command",
            status: "running",
            description: "ls ~/Desktop",
          },
        },
        { id: "agy:2" },
      ),
    ],
    { stopReason: "pending" },
  );

  const snapshot: AgentSnapshot = {
    configuration: {
      model: { provider: "antigravity", modelId: "gemini-helium" },
      thinkingLevel: "low",
    },
    transcript: [],
    operation: {
      id: "run-1",
      kind: "run",
      startedAt: 1,
      status: "running",
      fromTipId: null,
      runningTools: [],
      streamingMessage,
    },
    lastResult: null,
    faulted: false,
  };

  const renderSnapshot = async () =>
    act(async () =>
      root!.render(
        getChatMessages(snapshot).map((entry) =>
          createElement(ChatMessage, {
            key: entry.id,
            message: entry.message,
            tools: toolsForMessage(
              indexTools(getTools(snapshot)),
              entry.message.role === "assistant"
                ? entry.message.content.flatMap((part) =>
                    part.type === "toolCall" ? [part.id] : [],
                  )
                : [],
            ),
            streaming: entry.streaming,
            animate: false,
          }),
        ),
      ),
    );

  // Live streaming: web tool settled, bash tool running.
  await renderSnapshot();
  expect(container.textContent).toContain("Search web: arXiv cs.AI");
  expect(container.textContent).toContain("ls ~/Desktop");
  expect(container.textContent).toContain("Running");
  expect(container.textContent).not.toContain("[run_command]");

  // Final persisted turn with answer text after tool calls: tool cards stay above final text and expand cleanly.
  const settledMessage = fauxAssistantMessage(
    [
      { type: "thinking", thinking: "Checking desktop directory" },
      fauxToolCall(
        "web",
        {
          query: "arXiv cs.AI",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "search_web",
            status: "settled",
            description: "Search web: arXiv cs.AI",
            output: "Found 8 papers",
          },
        },
        { id: "agy:1" },
      ),
      fauxToolCall(
        "bash",
        {
          command: "ls ~/Desktop",
          [HARNESS_TOOL_META_KEY]: {
            rawName: "run_command",
            status: "settled",
            description: "ls ~/Desktop",
            output: "software\ndoc\n",
          },
        },
        { id: "agy:2" },
      ),
      { type: "text", text: "Here are your desktop files." },
    ],
    { stopReason: "stop" },
  );
  snapshot.transcript = [{ id: "m1", type: "message", message: settledMessage }];
  snapshot.operation = null;
  await renderSnapshot();

  const textOrder = container.textContent ?? "";
  expect(textOrder.indexOf("ls ~/Desktop")).toBeGreaterThan(-1);
  expect(textOrder.indexOf("Here are your desktop files.")).toBeGreaterThan(
    textOrder.indexOf("ls ~/Desktop"),
  );

  // Expand the bash tool card and verify clean args + output with no internal metadata leaked.
  const triggers = [...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
  const bashTrigger = triggers.find((btn) => btn.textContent?.includes("ls ~/Desktop"))!;
  await act(async () => bashTrigger.click());
  expect(container.textContent).toContain('"command": "ls ~/Desktop"');
  expect(container.textContent).toContain("software");
  expect(container.textContent).not.toContain(HARNESS_TOOL_META_KEY);
});

test("web_search and web_fetch render structured clickable source cards in ToolDetails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  const opened: string[] = [];
  window.eta = {
    openExternalUrl: async (url: string) => {
      opened.push(url);
    },
  } as unknown as typeof window.eta;

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const searchTool: SnapshotTool = {
    toolCallId: "ws-1",
    toolName: "web_search",
    description: "Search Vite+ docs",
    args: { query: "Vite+ docs" },
    status: "settled",
    isError: false,
    result: {
      content: [{ type: "text", text: "raw markdown" }],
      details: {
        kind: "web_search",
        provider: "tavily",
        providerName: "Tavily",
        query: "Vite+ docs",
        cached: true,
        resultCount: 1,
        results: [
          {
            url: "https://viteplus.dev/guide/",
            title: "Vite+ Guide",
            domain: "viteplus.dev",
            publishedAt: "2026-10-01",
            snippet: "Unified web toolchain.",
          },
        ],
      },
    },
  };

  const fetchTool: SnapshotTool = {
    toolCallId: "wf-1",
    toolName: "web_fetch",
    description: "Read Vite+ guide",
    args: { url: "https://viteplus.dev/guide/" },
    status: "settled",
    isError: false,
    result: {
      content: [{ type: "text", text: "# Vite+ Guide\n\nUnified CLI." }],
      details: {
        kind: "web_fetch",
        url: "https://viteplus.dev/guide/",
        finalUrl: "https://viteplus.dev/guide/",
        status: 200,
        contentType: "text/html",
        format: "markdown",
        truncated: true,
        bytes: 4096,
        title: "Vite+ Guide",
      },
    },
  };

  const codexSearchTool: SnapshotTool = {
    toolCallId: "ws-2",
    toolName: "web_search",
    description: "Search SSD prices",
    args: { query: "SSD prices" },
    status: "settled",
    isError: false,
    result: {
      content: [{ type: "text", text: "raw markdown" }],
      details: {
        kind: "web_search",
        provider: "openai-codex",
        providerName: "Codex",
        model: "gpt-5.6-luna",
        query: "SSD prices",
        cached: false,
        resultCount: 0,
        results: [],
      },
    },
  };

  await act(async () => {
    root!.render(createElement(TaskList, { tools: [searchTool, codexSearchTool, fetchTool] }));
  });

  const triggers = [...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
  expect(triggers).toHaveLength(3);
  await act(async () => {
    triggers[0]!.click();
    triggers[1]!.click();
    triggers[2]!.click();
  });

  expect(container.textContent).toContain("Tavily");
  expect(container.textContent).toContain("Codex");
  expect(container.textContent).toContain("gpt-5.6-luna");
  expect(container.textContent).toContain("Vite+ Guide");
  expect(container.textContent).toContain("Unified web toolchain.");
  expect(container.textContent).toContain("HTTP 200");
  expect(container.textContent).toContain("4.0 KB");

  const providerLogos = [...container.querySelectorAll<HTMLImageElement>("img")];
  expect(providerLogos).toHaveLength(2);
  expect(providerLogos[0]?.getAttribute("src")).toMatch(/tavily-color\.svg|data:image\/svg\+xml/);
  expect(providerLogos[1]?.getAttribute("src")).toMatch(/codex-color\.svg|data:image\/svg\+xml/);

  const linkButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.title === "https://viteplus.dev/guide/",
  )!;
  await act(async () => linkButton.click());
  expect(opened).toEqual(["https://viteplus.dev/guide/"]);
});
