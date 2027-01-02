// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Dialog } from "@/components/ui/dialog";
import { i18n } from "@/i18n";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { SearchDialogProps } from "./search-dialog-props";
import { ThreadSearchContent } from "./thread-search-content";
import { matchesCommandQuery } from "./command-palette-actions";

const roots: Root[] = [];

beforeEach(async () => {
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
  await i18n.changeLanguage("zh-CN");
});

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  await i18n.changeLanguage("zh-CN");
  document.body.replaceChildren();
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  vi.unstubAllGlobals();
});

async function renderSearch(overrides: Partial<SearchDialogProps & { onClose: () => void }> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const props: SearchDialogProps & { onClose: () => void } = {
    library: null,
    archived: false,
    busy: false,
    canCreate: true,
    runningThreadIds: new Set<string>(),
    onSelect: () => {},
    onNew: () => {},
    onChoose: () => {},
    onSkills: () => {},
    onClose: () => {},
    ...overrides,
  };
  await act(async () => {
    root.render(createElement(Dialog, { open: true }, createElement(ThreadSearchContent, props)));
  });
  return container;
}

function searchInput() {
  const input = document.querySelector<HTMLInputElement>("input");
  expect(input).not.toBeNull();
  return input!;
}

function actionLabels() {
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (option) => option.querySelector<HTMLElement>("span.flex-1")?.textContent?.trim() ?? "",
  );
}

async function setQuery(query: string) {
  const input = searchInput();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

test.each([
  ["New", "New chat"],
  ["new", "New chat"],
  ["Open", "Open folder"],
  ["open", "Open folder"],
  ["Skill", "Skill settings"],
  ["skill", "Skill settings"],
  ["  new  ", "New chat"],
])("English quick actions match %j case-insensitively", async (query, expected) => {
  await act(async () => i18n.changeLanguage("en"));
  await renderSearch();
  await setQuery(query);
  expect(actionLabels()).toEqual([expected]);
});

test("empty and whitespace queries keep every English quick action visible", async () => {
  await act(async () => i18n.changeLanguage("en"));
  await renderSearch();
  expect(actionLabels()).toEqual(["Skill settings", "New chat", "Open folder"]);
  await setQuery("   ");
  expect(actionLabels()).toEqual(["Skill settings", "New chat", "Open folder"]);
});

test("quick-action filtering follows locale changes without resetting the query", async () => {
  await renderSearch();
  const input = await setQuery("new");
  expect(actionLabels()).toEqual([]);

  await act(async () => i18n.changeLanguage("en"));
  expect(searchInput()).toBe(input);
  expect(input.value).toBe("new");
  expect(actionLabels()).toEqual(["New chat"]);

  await act(async () => i18n.changeLanguage("zh-CN"));
  expect(input.value).toBe("new");
  expect(actionLabels()).toEqual([]);
});

test("find-in-chat quick action filters cleanly and closes the dialog before triggering find", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onClose = vi.fn();
  const onFindInChat = vi.fn();
  await renderSearch({ onClose, onFindInChat });
  await setQuery("find");
  expect(actionLabels()).toEqual(["Find in chat"]);
  const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes("Find in chat"),
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onFindInChat).toHaveBeenCalledTimes(1);
});

test("markdown export quick actions filter cleanly and invoke copy/save handlers", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onClose = vi.fn();
  const onCopyChatMarkdown = vi.fn();
  const onSaveChatMarkdown = vi.fn();
  await renderSearch({ onClose, onCopyChatMarkdown, onSaveChatMarkdown });
  await setQuery("markdown");
  expect(actionLabels()).toEqual(["Copy chat as Markdown", "Save chat as Markdown…"]);

  const saveItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes("Save chat as Markdown…"),
  );
  expect(saveItem).toBeDefined();
  await act(async () => saveItem!.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onSaveChatMarkdown).toHaveBeenCalledTimes(1);
  expect(onCopyChatMarkdown).not.toHaveBeenCalled();
});

test("matchesCommandQuery matches multi-token queries case-insensitively", () => {
  expect(matchesCommandQuery("", ["Appearance: Dark"])).toBe(true);
  expect(matchesCommandQuery("dark theme", ["Appearance: Dark", "theme visual mode"])).toBe(true);
  expect(matchesCommandQuery("dark light", ["Appearance: Dark", "theme visual mode"])).toBe(false);
});

const loadedLibrary = {
  projects: [],
  workspaces: [],
  providers: [],
  credentials: [],
  models: [],
  threads: [],
  settings: { theme: "light" },
} as unknown as DesktopLibrary;

test("appearance options mark the active visual mode, skip redundant writes, and switch theme", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onClose = vi.fn();
  const onThemeChange = vi.fn();
  await renderSearch({
    library: loadedLibrary,
    theme: "light",
    onClose,
    onThemeChange,
  });

  await setQuery("theme");
  expect(actionLabels()).toEqual(["Appearance: System", "Appearance: Light", "Appearance: Dark"]);

  const lightItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes("Appearance: Light"),
  )!;
  expect(lightItem.textContent).toContain("Current");
  await act(async () => lightItem.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onThemeChange).not.toHaveBeenCalled();

  const darkItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes("Appearance: Dark"),
  )!;
  await act(async () => darkItem.click());
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onThemeChange).toHaveBeenCalledWith("dark");
});

test("appearance options stay disabled while the library is not loaded", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onThemeChange = vi.fn();
  await renderSearch({ library: null, theme: "system", onThemeChange });
  await setQuery("dark");
  const darkItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes("Appearance: Dark"),
  )!;
  expect(
    darkItem.hasAttribute("data-disabled") || darkItem.getAttribute("aria-disabled"),
  ).toBeTruthy();
});

test("settings categories appear only when searching and jump directly to the chosen category", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onClose = vi.fn();
  const onOpenSettings = vi.fn();
  await renderSearch({ library: loadedLibrary, onClose, onOpenSettings });

  // Initial empty list keeps individual settings sections hidden behind the single Settings action.
  expect(actionLabels()).toEqual(["Settings", "Skill settings", "New chat", "Open folder"]);

  // Keyword search jumps straight to the matching Settings category without empty-chat noise.
  await setQuery("notifications");
  expect(actionLabels()).toEqual(["Conversations"]);
  expect(document.body.textContent).not.toContain("No matching chats found");

  const conversationsItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')][0]!;
  await act(async () => conversationsItem.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpenSettings).toHaveBeenCalledWith("conversations");

  // Unmatched query still shows the empty state.
  await setQuery("zzzz-no-match");
  expect(actionLabels()).toEqual([]);
  expect(document.body.textContent).toContain("No matching chats found");

  // Chinese search matches localized settings and appearance keywords.
  await act(async () => i18n.changeLanguage("zh-CN"));
  await setQuery("沙盒");
  expect(actionLabels()).toEqual(["权限"]);
  await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
  expect(onOpenSettings).toHaveBeenLastCalledWith("permissions");

  // Cmd+, shortcut opens Settings from inside the dialog.
  await act(async () => {
    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true }),
    );
  });
  expect(onOpenSettings).toHaveBeenLastCalledWith();
});

test("workspace quick actions trigger code diff and sidebar toggle cleanly", async () => {
  await act(async () => i18n.changeLanguage("en"));
  const onClose = vi.fn();
  const onToggleSidebar = vi.fn();
  const onOpenDiff = vi.fn();
  await renderSearch({ onClose, onToggleSidebar, onOpenDiff });

  await setQuery("diff");
  expect(actionLabels()).toEqual(["Code diff"]);
  await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpenDiff).toHaveBeenCalledTimes(1);

  await setQuery("sidebar");
  expect(actionLabels()).toEqual(["Toggle sidebar"]);
  await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onToggleSidebar).toHaveBeenCalledTimes(1);
});
