// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { BotMessage, BotSnapshot } from "../bot/contracts.ts";
import { thread } from "../bot/fixtures.test-support.ts";

vi.mock("../ui.tsx", async () => {
  const React = await import("react");
  return {
    ScrollArea: ({ children }: { children: React.ReactNode }) =>
      React.createElement("div", {}, children),
    colors: {},
  };
});
vi.mock("react-native", async () => {
  const React = await import("react");
  const View = ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", {}, children);
  return {
    Animated: {
      Value: class {
        constructor() {}
      },
      View,
      loop: () => ({ start: () => {}, stop: () => {} }),
      sequence: () => ({}),
      timing: () => ({}),
      delay: () => ({}),
    },
    View,
    ScrollView: View,
    Text: View,
    Image: ({
      source,
      accessibilityLabel,
    }: {
      source?: { uri?: string };
      accessibilityLabel?: string;
    }) => React.createElement("img", { src: source?.uri, alt: accessibilityLabel }),
    Linking: { openURL: vi.fn() },
    Platform: { OS: "web" },
    StyleSheet: { create: (styles: unknown) => styles },
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
      accessibilityState,
    }: {
      children?: React.ReactNode;
      onPress: () => void;
      accessibilityLabel?: string;
      accessibilityState?: { expanded?: boolean };
    }) =>
      React.createElement(
        "button",
        {
          type: "button",
          onClick: onPress,
          "aria-label": accessibilityLabel,
          "aria-expanded": accessibilityState?.expanded,
        },
        children,
      ),
  };
});
const markdownRenderCounts = vi.hoisted(() => new Map<string, number>());

vi.mock("react-native-markdown-display", async () => {
  const React = await import("react");
  return {
    default: ({ children }: { children: React.ReactNode }) => {
      if (typeof children === "string") {
        markdownRenderCounts.set(children, (markdownRenderCounts.get(children) ?? 0) + 1);
      }
      return React.createElement("p", {}, children);
    },
  };
});
vi.mock("lucide-react-native", () => ({
  Brain: () => null,
  ChevronDown: () => null,
  ChevronRight: () => null,
  CircleX: () => null,
  FileCode2: () => null,
  FilePenLine: () => null,
  FileText: () => null,
  Globe: () => null,
  Monitor: () => null,
  Search: () => null,
  Terminal: () => null,
  Wrench: () => null,
}));

import { MessageView } from "./message.tsx";
import { buildToolIndex } from "../conversation.ts";

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  markdownRenderCounts.clear();
  vi.unstubAllGlobals();
});

function assistant(name = "read"): BotMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id: "call", name, arguments: { path: "original.txt" } }],
  };
}

function snapshot(message: BotMessage, overrides: Partial<BotSnapshot> = {}): BotSnapshot {
  return {
    ...thread.snapshot,
    transcript: [{ id: "assistant", message }],
    ...overrides,
  };
}

async function renderMessage(message: BotMessage, value: BotSnapshot) {
  await act(async () =>
    root.render(
      createElement(MessageView, { message, snapshot: value, tools: buildToolIndex(value) }),
    ),
  );
}

function button(text: string) {
  const found = [...document.querySelectorAll("button")].find((element) =>
    element.getAttribute("aria-label")?.includes(text),
  );
  expect(found, "Expected tool card containing " + text).toBeDefined();
  return found!;
}

async function press(element: HTMLButtonElement) {
  await act(async () => element.click());
}

test("a live status overrides saved stopped state while expanded results refresh on a new snapshot", async () => {
  const message = assistant();
  const result: BotMessage = {
    role: "toolResult",
    toolCallId: "call",
    toolName: "read",
    content: [{ type: "text", text: "Saved output" }],
  };
  const value = snapshot(message, {
    transcript: [
      { id: "assistant", message, toolStatus: "stopped" },
      { id: "result", message: result },
    ],
    operation: {
      id: "operation",
      status: "running",
      runningTools: [
        {
          toolCallId: "call",
          toolName: "read",
          args: {},
          status: "running",
          description: "Read the original file",
        },
      ],
    },
  });
  await renderMessage(message, value);
  const disclosure = button("Read the original file, Running");
  expect(document.body.textContent).not.toContain("Saved output");
  await press(disclosure);
  expect(document.body.textContent).toContain('"path": "original.txt"');
  expect(document.body.textContent).toContain("Saved output");

  await renderMessage(message, {
    ...value,
    transcript: [
      { id: "assistant", message },
      {
        id: "result",
        message: { ...result, content: [{ type: "text", text: "Current failure" }], isError: true },
      },
    ],
    operation: null,
  });
  expect(button("Failed").getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("Current failure");
  expect(document.body.textContent).not.toContain("Saved output");
  expect(document.body.textContent).not.toContain("Running");
  await press(button("Failed"));
  expect(document.body.textContent).not.toContain("Current failure");
});

test("saved stopped calls remain stopped and only the current streaming call is generating", async () => {
  const message = assistant();
  await renderMessage(
    message,
    snapshot(message, {
      transcript: [{ id: "assistant", message, toolStatus: "stopped" }],
    }),
  );
  expect(button("Stopped")).toBeDefined();

  await renderMessage(
    message,
    snapshot(message, {
      operation: { id: "operation", status: "running", runningTools: [] },
    }),
  );
  expect(button("Incomplete")).toBeDefined();

  await renderMessage(
    message,
    snapshot(message, {
      transcript: [],
      operation: {
        id: "operation",
        status: "running",
        runningTools: [],
        streamingMessage: message,
      },
    }),
  );
  expect(button("Generating")).toBeDefined();
});

test("nested live previews replace saved children and a waiting outer call remains actionable", async () => {
  const message = assistant("codemode");
  const value = snapshot(message, {
    transcript: [
      { id: "assistant", message },
      {
        id: "result",
        message: {
          role: "toolResult",
          toolCallId: "call",
          toolName: "codemode",
          content: [],
          details: {
            calls: [
              {
                id: 1,
                name: "read",
                args: "old arguments",
                status: "ok",
                result: { content: [{ type: "text", text: "Old nested output" }] },
              },
            ],
          },
        },
      },
    ],
  });
  await renderMessage(message, value);
  expect(document.querySelectorAll("button")).toHaveLength(1);
  await press(button("read"));
  expect(document.body.textContent).toContain("old arguments");
  expect(document.body.textContent).toContain("Old nested output");

  await renderMessage(message, {
    ...value,
    operation: {
      id: "operation",
      status: "running",
      runningTools: [
        { toolCallId: "call", toolName: "codemode", args: {}, status: "waiting" },
        {
          toolCallId: "call/c1",
          parentToolCallId: "call",
          toolName: "write",
          args: { path: "new.txt" },
          status: "running",
          description: "Update nested file",
          result: { content: [{ type: "text", text: "New nested output" }] },
        },
      ],
    },
  });
  expect(document.querySelectorAll("button")).toHaveLength(2);
  expect(button("codemode · original.txt, Waiting approval")).toBeDefined();
  expect(button("Update nested file, Running").getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain('"path": "new.txt"');
  expect(document.body.textContent).toContain("New nested output");
  expect(document.body.textContent).not.toContain("Old nested output");
});

test("grouped assistant turn renders a collapsible ReplyArea timeline above the final answer", async () => {
  const first: BotMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Inspecting target file" },
      { type: "text", text: "Checking file contents..." },
      { type: "toolCall", id: "call-read", name: "read", arguments: { path: "app.tsx" } },
    ],
  };
  const result: BotMessage = {
    role: "toolResult",
    toolCallId: "call-read",
    toolName: "read",
    content: [{ type: "text", text: "export default function App() {}" }],
  };
  const second: BotMessage = {
    role: "assistant",
    content: [{ type: "text", text: "Everything looks clean." }],
    stopReason: "stop",
  };
  const value = snapshot(first, {
    transcript: [
      { id: "a1", message: first },
      { id: "r1", message: result },
      { id: "a2", message: second },
    ],
  });

  await act(async () =>
    root.render(
      createElement(MessageView, {
        messages: [first, second],
        snapshot: value,
        tools: buildToolIndex(value),
      }),
    ),
  );

  const areaToggle = button("Thinking");
  expect(areaToggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("Inspecting target file");
  expect(document.body.textContent).toContain("Checking file contents...");
  expect(document.body.textContent).toContain("read · app.tsx");
  expect(document.body.textContent).toContain("Everything looks clean.");

  await press(areaToggle);
  expect(button("Thinking").getAttribute("aria-expanded")).toBe("false");
  expect(document.body.textContent).not.toContain("Inspecting target file");
  expect(document.body.textContent).toContain("Everything looks clean.");
});

test("computer tool displays description and renders its screenshot by default while collapsed without duplicating when expanded", async () => {
  const message: BotMessage = {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "call-computer",
        name: "computer",
        arguments: { description: "Inspect game menu", action: "screenshot" },
      },
      {
        type: "toolCall",
        id: "call-read",
        name: "read",
        arguments: { path: "logo.png" },
      },
    ],
  };
  const computerResult: BotMessage = {
    role: "toolResult",
    toolCallId: "call-computer",
    toolName: "computer",
    content: [
      { type: "text", text: '{"frame":{"id":"f1"}}' },
      { type: "image", data: "AA==", mimeType: "image/png" },
    ],
  };
  const readResult: BotMessage = {
    role: "toolResult",
    toolCallId: "call-read",
    toolName: "read",
    content: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
  };
  const value = snapshot(message, {
    toolIntents: { "call-computer": "Inspect game menu" },
    transcript: [
      { id: "a1", message },
      { id: "r1", message: computerResult },
      { id: "r2", message: readResult },
    ],
  });

  await renderMessage(message, value);

  const computerButton = button("Inspect game menu");
  expect(computerButton.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelectorAll("img")).toHaveLength(1);
  expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
  expect(document.body.textContent).not.toContain('"action": "screenshot"');

  await press(computerButton);
  expect(computerButton.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain('"action": "screenshot"');
  expect(document.querySelectorAll("img")).toHaveLength(1);

  await press(button("read"));
  expect(document.querySelectorAll("img")).toHaveLength(2);
});

test("settled assistant MessageView skips Markdown re-renders across streaming ticks and same-snapshot re-renders", async () => {
  const historicalReply: BotMessage = {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "index.ts" } },
      { type: "text", text: "Settled historical answer" },
    ],
    stopReason: "stop",
  };
  const historicalResult: BotMessage = {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text: "export const ok = true;" }],
  };
  const sharedTranscript: BotSnapshot["transcript"] = [
    { id: "a1", message: historicalReply },
    { id: "r1", message: historicalResult },
  ];

  const makeSnap = (streamText: string): BotSnapshot => ({
    ...thread.snapshot,
    transcript: sharedTranscript,
    toolIntents: { "call-1": "Read index" },
    operation: {
      id: "run",
      status: "running",
      runningTools: [],
      streamingMessage: {
        role: "assistant",
        content: [{ type: "text", text: streamText }],
      },
    },
  });

  const snap0 = makeSnap("Token 0");
  const tools0 = buildToolIndex(snap0);
  await act(async () =>
    root.render(
      createElement(MessageView, {
        messages: [historicalReply],
        snapshot: snap0,
        tools: tools0,
      }),
    ),
  );
  expect(markdownRenderCounts.get("Settled historical answer")).toBe(1);

  // Same snapshot & tools (e.g. composer typing re-render) must not re-render Markdown.
  await act(async () =>
    root.render(
      createElement(MessageView, {
        messages: [historicalReply],
        snapshot: snap0,
        tools: tools0,
      }),
    ),
  );
  expect(markdownRenderCounts.get("Settled historical answer")).toBe(1);

  // 10 streaming ticks updating the active streamingMessage must not re-render historical Markdown.
  for (let i = 1; i <= 10; i++) {
    const nextSnap = makeSnap(`Token ${i}`);
    await act(async () =>
      root.render(
        createElement(MessageView, {
          messages: [historicalReply],
          snapshot: nextSnap,
          tools: buildToolIndex(nextSnap),
        }),
      ),
    );
  }
  expect(markdownRenderCounts.get("Settled historical answer")).toBe(1);
});
