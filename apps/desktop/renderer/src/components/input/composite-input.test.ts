// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopBridge } from "../../../../src/bridge.ts";
import type { ImageAttachment } from "@eta/core/images/types";
import { CompositeInput } from "./composite-input";
import type { CompositeInputProps, InputModel } from "./types";
import { ChatMessage } from "@/components/chat/chat-message";
import { MarkdownActionsProvider } from "@/agent/markdown-actions";
import {
  COMPOSER_CONTEXT_SENTINEL,
  parseComposerPrompt,
  serializeComposerPrompt,
  type PreparedAttachmentResult,
  type WorkspaceFileSearchResult,
} from "../../../../src/shared/composer-context.ts";
import { ToastProvider } from "@/components/ui/toast";
import { i18n } from "@/i18n";

const NativeReader = FileReader;
let readers: ControlledReader[] = [];
class ControlledReader extends NativeReader {
  file?: Blob;
  done = false;
  override readAsDataURL(file: Blob) {
    this.file = file;
    readers.push(this);
  }
  finish(fail = false) {
    if (this.done) return;
    this.done = true;
    Object.defineProperty(this, "result", { value: "data:image/png;base64,AA==" });
    this.dispatchEvent(new ProgressEvent(fail ? "error" : "load"));
  }
}
function image(name: string): ImageAttachment {
  return { type: "image", mimeType: "image/png", data: "AA==", name };
}
let root: Root;
let unmounted: boolean;
let gate: ReturnType<typeof Promise.withResolvers<ImageAttachment>>;
let prepare: ReturnType<typeof vi.fn<DesktopBridge["prepareImage"]>>;
let submit = vi.fn<NonNullable<CompositeInputProps["onSubmit"]>>();
let previousLanguage: string;
const originalAnimations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getAnimations");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("FileReader", ControlledReader);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  previousLanguage = i18n.language;
  await i18n.changeLanguage("en");
  readers = [];
  gate = Promise.withResolvers<ImageAttachment>();
  prepare = vi.fn<DesktopBridge["prepareImage"]>(async (source) =>
    image("name" in source ? source.name : source.path),
  );
  submit = vi.fn<NonNullable<CompositeInputProps["onSubmit"]>>(async () => {});
  vi.stubGlobal("eta", { prepareImage: prepare });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  unmounted = false;
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, { defaultValue: "Describe", onSubmit: submit }),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => {
    if (!unmounted) root.unmount();
  });
  await act(async () => {
    gate.resolve(image("first.png"));
    for (const reader of readers) reader.finish();
    await Promise.resolve();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  if (originalAnimations)
    Object.defineProperty(HTMLElement.prototype, "getAnimations", originalAnimations);
  else Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  await i18n.changeLanguage(previousLanguage);
});
function button(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error("Missing button " + label);
  return found;
}
function remove(name: string) {
  button(i18n.t("chat:imageAttachments.remove", { name })).click();
}
async function add(files: File[], entry: "picker" | "paste" | "drop" = "picker") {
  await act(async () => {
    if (entry === "picker") {
      const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(picker, "files", { configurable: true, value: files });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const event = new Event(entry, { bubbles: true, cancelable: true });
      Object.defineProperty(event, entry === "paste" ? "clipboardData" : "dataTransfer", {
        value: { files, types: ["Files"] },
      });
      document.querySelector("textarea")!.dispatchEvent(event);
    }
  });
}
function file(name: string) {
  return new File(["fixture"], name, { type: "image/png" });
}
async function send(expected: ImageAttachment[]) {
  const send = button(i18n.t("chat:actionToolbar.sendMessage"));
  expect(send.disabled).toBe(false);
  await act(async () => send.click());
  expect(submit).toHaveBeenCalledWith("Describe", expected);
}
const cases = (["read", "prepare"] as const).flatMap((phase) =>
  (["current", "remove", "unmount"] as const).flatMap((action) =>
    [false, true].map((fail) => ({ phase, action, fail })),
  ),
);
test.each(cases)(
  "attachment continuation: $phase $action failure=$fail",
  async ({ phase, action, fail }) => {
    if (phase === "prepare")
      prepare.mockImplementation(async (source) =>
        "name" in source && source.name === "first.png" ? gate.promise : image("second.png"),
      );
    await add([file("first.png")]);
    expect(readers).toHaveLength(1);
    if (phase === "prepare") {
      await act(async () => readers[0]!.finish());
      expect(prepare).toHaveBeenCalledOnce();
    }
    if (action === "remove") await act(async () => remove("first.png"));
    if (action === "unmount")
      await act(async () => {
        root.unmount();
        unmounted = true;
      });
    await act(async () => {
      if (phase === "read") readers[0]!.finish(fail);
      else if (fail) gate.reject(new Error("Cannot decode first image"));
      else gate.resolve(image("first.png"));
    });
    const error =
      phase === "read"
        ? i18n.t("chat:compositeInput.cannotReadTheImage")
        : "Cannot decode first image";
    if (action === "current") {
      if (fail) {
        expect(document.body.textContent).toContain(error);
        expect(button(i18n.t("chat:actionToolbar.sendMessage")).disabled).toBe(true);
      } else {
        expect(document.querySelector('img[alt="first.png"]')).not.toBeNull();
        await send([image("first.png")]);
      }
      return;
    }
    expect(document.body.textContent).not.toContain(error);
    if (phase === "read") expect(prepare).not.toHaveBeenCalled();
    if (action === "remove") {
      await add([file("second.png")]);
      await act(async () => readers[1]!.finish());
      expect(document.querySelector('img[alt="second.png"]')).not.toBeNull();
      await send([image("second.png")]);
    }
  },
);

test.each([false, true])(
  "removing a queued attachment skips its read but continues the batch, first fails=%s",
  async (fail) => {
    const first = file("first.png"),
      second = file("second.png"),
      third = file("third.png");
    await add([first, second, third], fail ? "paste" : "drop");
    expect(readers).toHaveLength(1);
    await act(async () => remove("second.png"));
    await act(async () => readers[0]!.finish(fail));
    expect(readers[1]?.file).toBe(third);
    await act(async () => readers[1]!.finish());
    expect(document.querySelector('img[alt="third.png"]')).not.toBeNull();
    if (fail) await act(async () => remove("first.png"));
    await send(fail ? [image("third.png")] : [image("first.png"), image("third.png")]);
    expect(
      prepare.mock.calls.every(([source]) => !("name" in source) || source.name !== "second.png"),
    ).toBe(true);
  },
);

async function renderStreaming(props: Partial<CompositeInputProps> = {}) {
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, {
          defaultValue: "Describe",
          onSubmit: submit,
          isRunning: true,
          allowSubmitWhileRunning: true,
          inputQueueSupported: true,
          ...props,
        }),
      ),
    ),
  );
}
async function typeDraft(value: string) {
  await act(async () => {
    const input = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function enter(options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => document.querySelector("textarea")!.dispatchEvent(event));
  return event;
}

test.each([false, true])(
  "streaming Enter sends steer and Cmd+Enter sends follow-up, emptying the field without losing focus (meta=%s)",
  async (metaKey) => {
    const admitted = Promise.withResolvers<void>();
    submit.mockImplementation(() => admitted.promise);
    await renderStreaming();
    try {
      const event = await enter({ metaKey });
      expect(event.defaultPrevented).toBe(true);
      expect(submit).toHaveBeenCalledWith("Describe", undefined, metaKey ? "followUp" : "steer");
      const input = document.querySelector("textarea")!;
      expect(input.value).toBe("");
      // Disabling the field would drop its focus; read-only still blocks edits until admission.
      expect(input.disabled).toBe(false);
      expect(input.readOnly).toBe(true);
      await act(async () => admitted.resolve());
      expect(document.querySelector("textarea")!.value).toBe("");
      expect(document.querySelector("textarea")!.readOnly).toBe(false);
    } finally {
      await act(async () => admitted.resolve());
    }
  },
);

test.each([{ shiftKey: true }, { isComposing: true }, { ctrlKey: true }, { altKey: true }])(
  "streaming leaves newline/IME/platform shortcuts alone: %j",
  async (options) => {
    await renderStreaming();
    expect((await enter(options)).defaultPrevented).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect(document.querySelector("textarea")!.value).toBe("Describe");
  },
);

test("one action switches from stop to send while typing and back after admission", async () => {
  const stop = vi.fn();
  await renderStreaming({ onStop: stop });
  await typeDraft("");
  const original = button(i18n.t("chat:actionToolbar.stopGeneration"));
  const count = document.querySelectorAll("footer button").length;
  await typeDraft("new constraint");
  const send = button(i18n.t("chat:actionToolbar.sendMessage"));
  expect(send).toBe(original);
  expect(document.querySelectorAll("footer button").length).toBe(count);
  await act(async () => send.click());
  expect(submit).toHaveBeenCalledWith("new constraint", undefined, "steer");
  expect(document.querySelector("textarea")!.value).toBe("");
  expect(button(i18n.t("chat:actionToolbar.stopGeneration"))).toBe(original);
  await act(async () => original.click());
  expect(stop).toHaveBeenCalledOnce();
});

test("a rejected streaming admission keeps text and attachments ready to retry", async () => {
  await renderStreaming();
  await add([file("constraint.png")]);
  await act(async () => readers[0]!.finish());
  submit.mockRejectedValue(new Error("Queue is full"));
  await enter({ metaKey: true });
  expect(document.body.textContent).toContain("Queue is full");
  expect(document.querySelector("textarea")!.value).toBe("Describe");
  expect(document.querySelector('img[alt="constraint.png"]')).not.toBeNull();
  expect(button(i18n.t("chat:actionToolbar.sendMessage")).disabled).toBe(false);
});

let renderKey = 0;

async function renderComposer(props: Partial<CompositeInputProps> = {}) {
  renderKey += 1;
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, {
          key: `composer-${renderKey}`,
          defaultValue: "",
          onSubmit: submit,
          ...props,
        }),
      ),
    ),
  );
}

async function dispatchKey(key: string, options: KeyboardEventInit & { keyCode?: number } = {}) {
  const { keyCode, ...init } = options;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { configurable: true, value: keyCode });
  }
  await act(async () => document.querySelector("textarea")!.dispatchEvent(event));
  return event;
}

test("slash menu opens on / and Chinese 、, guards IME, inserts skills, and runs /terminal and /clear", async () => {
  const toggleTerminal = vi.fn();
  const compact = vi.fn();
  const skills = vi.fn(async () => ({
    directories: [],
    errors: [],
    skills: [
      {
        id: "skill-1",
        name: "better-readme",
        description: "Audit README structure",
        directory: "/skills/better-readme",
        filePath: "/skills/better-readme/SKILL.md",
        source: "personal" as const,
        enabled: true,
      },
    ],
  }));
  vi.stubGlobal("eta", { prepareImage: prepare, skills });

  await renderComposer({
    onToggleTerminal: toggleTerminal,
    onCompact: compact,
  });

  // Chinese enumeration comma in empty composer rewrites to / and opens slash menu.
  await typeDraft("、");
  expect(document.querySelector("textarea")!.value).toBe("/");
  const listbox = () => document.querySelector('[role="listbox"]');
  expect(listbox()).not.toBeNull();
  expect(listbox()!.textContent).toContain("/terminal");
  expect(listbox()!.textContent).toContain("/clear");
  expect(listbox()!.textContent).toContain("/better-readme");

  // /compact is disabled when no threadId is present.
  const compactOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (opt) => opt.textContent?.includes("/compact"),
  );
  expect(compactOption?.disabled).toBe(true);

  // IME keyCode 229 and isComposing must not navigate, select, or submit.
  await typeDraft("/term");
  const imeEvent = await dispatchKey("Enter", { keyCode: 229 });
  expect(imeEvent.defaultPrevented).toBe(false);
  expect(toggleTerminal).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();

  const composingEvent = await dispatchKey("ArrowDown", { isComposing: true });
  expect(composingEvent.defaultPrevented).toBe(false);

  // Real Enter executes /terminal immediately and clears the input.
  await dispatchKey("Enter");
  expect(toggleTerminal).toHaveBeenCalledOnce();
  expect(document.querySelector("textarea")!.value).toBe("");
  expect(listbox()).toBeNull();

  // Keyboard navigation (ArrowDown / ArrowUp) updates aria-selected option.
  await typeDraft("/");
  const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options()[0]!.getAttribute("aria-selected")).toBe("true");
  await dispatchKey("ArrowDown");
  expect(options()[1]!.getAttribute("aria-selected")).toBe("true");
  await dispatchKey("ArrowUp");
  expect(options()[0]!.getAttribute("aria-selected")).toBe("true");

  // Selecting a skill inserts $<skill.name> into the composer.
  await typeDraft("/better");
  await dispatchKey("Enter");
  expect(document.querySelector("textarea")!.value).toBe("$better-readme ");
  expect(submit).not.toHaveBeenCalled();

  // Escape dismisses the menu cleanly.
  await typeDraft("/");
  expect(listbox()).not.toBeNull();
  await dispatchKey("Escape");
  expect(listbox()).toBeNull();

  // /clear clears draft and attachments immediately.
  await add([file("snap.png")]);
  await act(async () => readers[0]!.finish());
  expect(document.querySelector('img[alt="snap.png"]')).not.toBeNull();
  await typeDraft("/clear");
  await dispatchKey("Enter");
  expect(document.querySelector("textarea")!.value).toBe("");
  expect(document.querySelector('img[alt="snap.png"]')).toBeNull();
});

test("slash menu offers the selected local agent's commands and leaves them in the message", async () => {
  const agentCommands = vi.fn(async () => [{ name: "swarm", description: "Start a team" }]);
  vi.stubGlobal("eta", { prepareImage: prepare, agentCommands });
  const model = (provider: string) =>
    ({ id: "neon", name: "Neon", provider, thinkingLevels: [] }) as unknown as InputModel;
  await renderComposer({ model: model("antigravity") });
  await typeDraft("/swarm");
  const listbox = () => document.querySelector('[role="listbox"]');
  expect(agentCommands).toHaveBeenCalledWith("antigravity");
  expect(listbox()!.textContent).toContain("Start a team");
  await dispatchKey("Enter");
  expect(document.querySelector("textarea")!.value).toBe("/swarm ");
  expect(submit).not.toHaveBeenCalled();
  expect(listbox()).toBeNull();

  // Another provider does not run them.
  await renderComposer({ model: model("anthropic") });
  await typeDraft("/swarm");
  expect(listbox()!.textContent).not.toContain("Start a team");
  expect(agentCommands).toHaveBeenCalledOnce();
});

test("@diff attaches live workspace diff summary and rejected submit preserves context chips", async () => {
  const workspaceChanges = vi.fn(async () => ({
    status: "ready" as const,
    workspaceId: "ws-1",
    scope: "all" as const,
    revision: "rev-1",
    files: [
      {
        id: "f1",
        path: "src/index.ts",
        kind: "modified" as const,
        staged: false,
        unstaged: true,
      },
    ],
  }));
  const workspaceFileDiff = vi.fn(async () => ({
    status: "ready" as const,
    path: "src/index.ts",
    patch: "@@ -1 +1 @@\n-old\n+new",
  }));
  vi.stubGlobal("eta", {
    prepareImage: prepare,
    workspaceChanges,
    workspaceFileDiff,
  });

  await renderComposer({
    workspaceId: "ws-1",
    diffAvailable: true,
  });

  await typeDraft("@diff");
  await dispatchKey("Enter");
  expect(workspaceChanges).toHaveBeenCalledWith({ workspaceId: "ws-1", scope: "all" });
  expect(document.body.textContent).toContain("@diff");
  expect(document.body.textContent).toContain("1 file");

  // Rejected submit keeps the @diff chip intact for retry.
  submit.mockRejectedValueOnce(new Error("Temporary failure"));
  await act(async () => button(i18n.t("chat:actionToolbar.sendMessage")).click());
  expect(document.body.textContent).toContain("Temporary failure");
  expect(document.body.textContent).toContain("@diff");

  submit.mockResolvedValueOnce(undefined);
  await act(async () => button(i18n.t("chat:actionToolbar.sendMessage")).click());
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[0]![0]).toBe(submit.mock.calls[1]![0]);
  expect(submit.mock.calls[1]![0]).toContain("@@ -1 +1 @@");
});

test("@ mention searches workspace files with stale drop, attaches @terminal and deduped files, and serializes on submit", async () => {
  vi.useFakeTimers();
  try {
    const firstSearch = Promise.withResolvers<WorkspaceFileSearchResult>();
    const secondSearch = Promise.withResolvers<WorkspaceFileSearchResult>();
    const searchWorkspaceFiles = vi
      .fn<NonNullable<DesktopBridge["searchWorkspaceFiles"]>>()
      .mockImplementationOnce(() => firstSearch.promise)
      .mockImplementationOnce(() => secondSearch.promise);
    const prepareAttachment = vi.fn<NonNullable<DesktopBridge["prepareAttachment"]>>(
      async ({ source }): Promise<PreparedAttachmentResult> => {
        const path = "path" in source ? source.path : source.name;
        return {
          status: "ready",
          kind: "text",
          name: path.split("/").at(-1) ?? path,
          path,
          displayPath: path,
          content: `content of ${path}`,
          truncated: false,
          totalLines: 12,
          size: 128,
        };
      },
    );
    vi.stubGlobal("eta", {
      prepareImage: prepare,
      searchWorkspaceFiles,
      prepareAttachment,
    });

    await renderComposer({
      workspaceId: "ws-1",
      openFiles: [{ path: "src/open.ts", name: "open.ts" }],
      readActiveTerminalOutput: () => "FAIL tests/auth.test.ts\nAssertionError: expected 200",
    });

    await typeDraft("@");
    await act(async () => {
      vi.advanceTimersByTime(80);
    });
    expect(searchWorkspaceFiles).toHaveBeenCalledTimes(1);

    // Type a more specific query before the first search resolves.
    await typeDraft("@app");
    await act(async () => {
      vi.advanceTimersByTime(80);
    });
    expect(searchWorkspaceFiles).toHaveBeenCalledTimes(2);

    // Resolve newer query first, then stale query; stale result must be dropped.
    await act(async () => {
      secondSearch.resolve({
        status: "ready",
        items: [
          { path: "src/components", name: "components", kind: "dir" },
          { path: "src/app.ts", name: "app.ts", kind: "file", modified: true },
        ],
        truncated: false,
      });
      await Promise.resolve();
    });
    await act(async () => {
      firstSearch.resolve({
        status: "ready",
        items: [{ path: "src/stale.ts", name: "stale.ts", kind: "file" }],
        truncated: false,
      });
      await Promise.resolve();
    });

    const listbox = document.querySelector('[role="listbox"]')!;
    expect(listbox.textContent).toContain("app.ts");
    expect(listbox.textContent).not.toContain("stale.ts");

    // Tab on folder keeps @dir/ in textarea instead of attaching.
    await dispatchKey("Tab");
    expect(document.querySelector("textarea")!.value).toBe("@src/components/");

    // Attach @terminal via mention menu.
    await typeDraft("@term");
    await dispatchKey("Enter");
    expect(document.body.textContent).toContain("@terminal");
    expect(document.querySelector("textarea")!.value).toBe("");

    // Select open file from boosted Context section twice to verify deduplication.
    await typeDraft("@open");
    await dispatchKey("Enter");
    await typeDraft("@open");
    await dispatchKey("Enter");
    const openFileChips = [...document.querySelectorAll("button")].filter(
      (btn) =>
        btn.getAttribute("aria-label") ===
        i18n.t("chat:imageAttachments.remove", { name: "open.ts" }),
    );
    expect(openFileChips).toHaveLength(1);

    // Context-only submission (empty text) serializes deterministic eta-context envelope.
    const sendBtn = button(i18n.t("chat:actionToolbar.sendMessage"));
    expect(sendBtn.disabled).toBe(false);
    await act(async () => sendBtn.click());

    expect(submit).toHaveBeenCalledOnce();
    const [sentPrompt, sentImages] = submit.mock.calls[0]!;
    expect(sentImages).toBeUndefined();
    expect(sentPrompt).toContain(COMPOSER_CONTEXT_SENTINEL);
    const parsed = parseComposerPrompt(sentPrompt);
    expect(parsed.text).toBe("");
    expect(parsed.contexts.map((c) => c.label)).toEqual(["@terminal", "open.ts"]);
  } finally {
    vi.useRealTimers();
  }
});

test("supports multi-type file attach via chooseFiles/drop, guards Word/Keynote paste, and collapses large text paste", async () => {
  const chooseFiles = vi.fn(async () => ["/repo/docs/spec.pdf"]);
  const getPathForFile = vi.fn((f: File) => (f.name === "notes.md" ? "/repo/notes.md" : null));
  const readClipboardFiles = vi.fn(async () => [] as string[]);
  const prepareAttachment = vi.fn<NonNullable<DesktopBridge["prepareAttachment"]>>(
    async ({ source }): Promise<PreparedAttachmentResult> => {
      const path = "path" in source ? source.path : source.name;
      if (path.endsWith(".pdf")) {
        return {
          status: "ready",
          kind: "pdf",
          name: "spec.pdf",
          path,
          displayPath: "docs/spec.pdf",
          content: "PDF extracted text",
          pages: 3,
          truncated: false,
          size: 4096,
        };
      }
      return {
        status: "ready",
        kind: "text",
        name: "notes.md",
        path,
        displayPath: "notes.md",
        content: "# Notes",
        truncated: false,
        totalLines: 1,
        size: 7,
      };
    },
  );
  vi.stubGlobal("eta", {
    prepareImage: prepare,
    chooseFiles,
    getPathForFile,
    readClipboardFiles,
    prepareAttachment,
  });

  await renderComposer({ workspaceId: "ws-1", cwd: "/repo" });

  // Paperclip opens native chooseFiles picker and attaches PDF chip.
  await act(async () => {
    button(i18n.t("chat:actionToolbar.attachFiles")).click();
  });
  expect(chooseFiles).toHaveBeenCalledWith({ cwd: "/repo", multiple: true });
  expect(document.body.textContent).toContain("spec.pdf");
  expect(document.body.textContent).toContain("3 pages");

  // Drag-and-drop resolves local path via getPathForFile -> prepareAttachment without FileReader.
  await add([new File(["# Notes"], "notes.md", { type: "text/markdown" })], "drop");
  expect(getPathForFile).toHaveBeenCalled();
  expect(document.body.textContent).toContain("notes.md");

  // Mixed Word/Keynote paste (non-empty text + pathless image) must NOT intercept as image attachment.
  const wordPaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(wordPaste, "clipboardData", {
    value: {
      files: [new File(["img"], "image.png", { type: "image/png" })],
      getData: (type: string) => (type === "text/plain" ? "Copied paragraph from Keynote" : ""),
    },
  });
  await act(async () => document.querySelector("textarea")!.dispatchEvent(wordPaste));
  expect(wordPaste.defaultPrevented).toBe(false);
  expect(document.querySelector('img[alt="image.png"]')).toBeNull();

  // Large text paste (> 4000 chars) collapses into a removable pasted-text.txt chip.
  const hugeText = "line\n".repeat(900);
  const largePaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(largePaste, "clipboardData", {
    value: {
      files: [],
      getData: (type: string) => (type === "text/plain" ? hugeText : ""),
    },
  });
  await act(async () => document.querySelector("textarea")!.dispatchEvent(largePaste));
  expect(largePaste.defaultPrevented).toBe(true);
  expect(document.body.textContent).toContain("pasted-text.txt");

  // Holding Shift skips large-paste collapse and allows normal text paste.
  await dispatchKey("Shift", { shiftKey: true });
  const shiftLargePaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(shiftLargePaste, "clipboardData", {
    value: {
      files: [],
      getData: (type: string) => (type === "text/plain" ? hugeText : ""),
    },
  });
  await act(async () => document.querySelector("textarea")!.dispatchEvent(shiftLargePaste));
  expect(shiftLargePaste.defaultPrevented).toBe(false);
  await act(async () =>
    document
      .querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", shiftKey: false, bubbles: true })),
  );

  // Finder clipboard paste attaches OS files when clipboard has no renderer files and empty plain text.
  readClipboardFiles.mockResolvedValueOnce(["/repo/notes.md"]);
  const finderPaste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(finderPaste, "clipboardData", {
    value: {
      files: [],
      getData: () => "",
    },
  });
  await act(async () => document.querySelector("textarea")!.dispatchEvent(finderPaste));
  expect(readClipboardFiles).toHaveBeenCalled();

  // Submitting sends all three non-image contexts cleanly.
  await typeDraft("Summarize these");
  await act(async () => button(i18n.t("chat:actionToolbar.sendMessage")).click());
  const [sentPrompt] = submit.mock.calls[0]!;
  const parsed = parseComposerPrompt(sentPrompt);
  expect(parsed.text).toBe("Summarize these");
  expect(parsed.contexts.map((c) => c.kind)).toEqual(["pdf", "file", "pasted"]);
});

test("ChatMessage renders right-aligned context chips above user bubble without raw sentinel markup", async () => {
  const openFile = vi.fn();
  const serialized = serializeComposerPrompt("Please review this function", [
    { kind: "file", label: "app.ts", path: "src/app.ts", meta: "L42", content: "const a = 1;" },
    { kind: "terminal", label: "@terminal", meta: "15 lines", content: "error log" },
  ]);

  await act(async () =>
    root.render(
      createElement(
        MarkdownActionsProvider,
        {
          value: {
            workspaceId: "ws-1",
            cloud: false,
            editors: [],
            openFile,
            openFileExternal: async () => {},
            openWebInBrowser: () => {},
            openWebExternal: async () => {},
          },
        },
        createElement(ChatMessage, {
          message: { role: "user", content: serialized, timestamp: 1 },
          tools: [],
          animate: false,
        }),
      ),
    ),
  );

  const bubble = document.querySelector("article")!;
  expect(bubble.textContent).toBe("Please review this function");
  expect(bubble.textContent).not.toContain(COMPOSER_CONTEXT_SENTINEL);
  expect(document.body.textContent).toContain("@terminal");

  const fileChip = [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("app.ts"),
  );
  expect(fileChip).toBeDefined();
  await act(async () => fileChip!.click());
  expect(openFile).toHaveBeenCalledWith({ workspaceId: "ws-1", path: "src/app.ts", line: 42 });
});

test("Antigravity composer previews and submits native GIF/MP4, blocks MP4 after model switch, and ChatMessage renders video", async () => {
  const gifAttachment: ImageAttachment = {
    type: "image",
    name: "anim.gif",
    mimeType: "image/gif",
    data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  };
  const mp4Attachment: ImageAttachment = {
    type: "image",
    name: "demo.mp4",
    mimeType: "video/mp4",
    data: "AAAAGGZ0eXBpc29tAAACAGlzb21tcDQx",
  };
  const prepareAttachment = vi.fn(
    async (input: {
      source: { path?: string; name?: string };
    }): Promise<PreparedAttachmentResult> => {
      const target = input.source.path ?? input.source.name ?? "";
      if (target.endsWith(".mp4")) {
        return {
          status: "ready",
          kind: "video",
          name: "demo.mp4",
          size: 24,
          attachment: mp4Attachment,
        };
      }
      return {
        status: "ready",
        kind: "image",
        name: "anim.gif",
        size: 42,
        attachment: gifAttachment,
      };
    },
  );
  prepare.mockImplementation(async (source, _cwd, provider) => {
    const name = "path" in source ? source.path : source.name;
    if (name.endsWith(".mp4")) {
      if (provider !== "antigravity") throw new Error("unsupported video");
      return mp4Attachment;
    }
    return provider === "antigravity" ? gifAttachment : { ...gifAttachment, mimeType: "image/png" };
  });
  vi.stubGlobal("eta", {
    prepareImage: prepare,
    prepareAttachment,
    getPathForFile: (f: File) => `/tmp/${f.name}`,
  });

  const antigravityModel = {
    provider: "antigravity",
    id: "gemini-4-neon",
    name: "Gemini Neon",
    thinkingLevels: ["low", "high"] as const,
  };
  const directModel = {
    provider: "anthropic",
    id: "claude-sonnet",
    name: "Claude Sonnet",
    thinkingLevels: [] as const,
  };

  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, {
          defaultValue: "Describe",
          model: antigravityModel,
          onSubmit: submit,
        }),
      ),
    ),
  );
  await typeDraft("Watch this");

  await add([
    new File(["gif"], "anim.gif", { type: "image/gif" }),
    new File(["mp4"], "demo.mp4", { type: "video/mp4" }),
  ]);

  expect(document.querySelector('img[alt="anim.gif"]')?.getAttribute("src")).toContain(
    "data:image/gif;base64,",
  );
  expect(document.querySelector('video[aria-label="demo.mp4"]')?.getAttribute("src")).toContain(
    "data:video/mp4;base64,",
  );

  // Switching to a non-Antigravity model rejects submitting the attached MP4 while preserving it.
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, {
          defaultValue: "Watch this",
          model: directModel,
          onSubmit: submit,
        }),
      ),
    ),
  );
  await act(async () => button(i18n.t("chat:actionToolbar.sendMessage")).click());
  expect(submit).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(
    i18n.t("chat:compositeInput.thisModelDoesNotSupportVideoAttachments"),
  );
  expect(document.querySelector('video[aria-label="demo.mp4"]')).not.toBeNull();

  // Switching back to Antigravity submits native GIF and MP4 intact.
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CompositeInput, {
          defaultValue: "Watch this",
          model: antigravityModel,
          onSubmit: submit,
        }),
      ),
    ),
  );
  await act(async () => button(i18n.t("chat:actionToolbar.sendMessage")).click());
  expect(submit).toHaveBeenCalledWith("Watch this", [gifAttachment, mp4Attachment]);

  // ChatMessage renders GIF as <img> and MP4 as <video controls>.
  await act(async () =>
    root.render(
      createElement(ChatMessage, {
        message: {
          role: "user",
          content: [
            { type: "text", text: "Watch this" },
            { type: "image", mimeType: gifAttachment.mimeType, data: gifAttachment.data },
            { type: "image", mimeType: mp4Attachment.mimeType, data: mp4Attachment.data },
          ],
          timestamp: 1,
        },
        tools: [],
        animate: false,
      }),
    ),
  );
  expect(document.querySelector("img")?.getAttribute("src")).toContain("data:image/gif;base64,");
  const video = document.querySelector("video");
  expect(video?.getAttribute("src")).toContain("data:video/mp4;base64,");
  expect(video?.controls).toBe(true);
});
