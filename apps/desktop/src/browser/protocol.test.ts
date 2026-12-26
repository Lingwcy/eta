import { expect, test } from "vite-plus/test";
import { browserAddress, desktopShortcut } from "./protocol.ts";

test("addresses support domains, local servers, full URLs and search queries", () => {
  expect(browserAddress(" example.com/path?q=1 ")).toBe("https://example.com/path?q=1");
  expect(browserAddress("localhost:5173/page")).toBe("http://localhost:5173/page");
  expect(browserAddress("127.0.0.1:8080")).toBe("http://127.0.0.1:8080/");
  expect(browserAddress("https://example.com/#fragment")).toBe("https://example.com/#fragment");
  expect(browserAddress("Eta 标签栏")).toBe(
    "https://duckduckgo.com/?q=Eta%20%E6%A0%87%E7%AD%BE%E6%A0%8F",
  );
});

test.each([
  "javascript:alert(1)",
  "data:text/html,hello",
  "file:///etc/passwd",
  "ftp://example.com",
  "",
])("unsupported address %s cannot enter guest contents", (url) =>
  expect(() => browserAddress(url)).toThrow(),
);

test("browser shortcuts work with both platform modifiers and preserve ordinary typing", () => {
  expect(desktopShortcut({ key: "t", meta: true })).toBe("new-browser");
  expect(desktopShortcut({ key: "T", control: true, shift: true })).toBe("reopen-tab");
  expect(desktopShortcut({ key: "Tab", control: true, shift: true })).toBe("previous-tab");
  expect(desktopShortcut({ key: "w", control: true })).toBe("close-tab");
  expect(desktopShortcut({ key: "9", meta: true })).toEqual({ select: 8 });
  expect(desktopShortcut({ key: "l", meta: true })).toBe("focus-address");
  expect(desktopShortcut({ key: "k", meta: true, mac: true })).toBe("search");
  expect(desktopShortcut({ key: "k", control: true })).toBe("search");
  expect(desktopShortcut({ key: "k", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "b", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "n", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "t", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "w", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "l", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "b", meta: true, mac: true })).toBe("toggle-sidebar");
  expect(desktopShortcut({ key: "Tab", control: true, mac: true })).toBe("next-tab");
  expect(desktopShortcut({ key: "t" })).toBeUndefined();
  expect(desktopShortcut({ key: "t", control: true, alt: true })).toBeUndefined();
});

test("right sidebar shortcut is shared by the desktop and native browser views", () => {
  expect(desktopShortcut({ key: "ArrowLeft", alt: true })).toBe("toggle-inspector");
  expect(desktopShortcut({ key: "ArrowLeft" })).toBeUndefined();
  expect(desktopShortcut({ key: "ArrowLeft", alt: true, shift: true })).toBeUndefined();
});

test("terminal toggle shortcut supports Ctrl+Backquote cross-platform and Cmd+J on macOS only", () => {
  expect(desktopShortcut({ key: "`", control: true })).toBe("toggle-terminal");
  expect(desktopShortcut({ key: "`", control: true, mac: true })).toBe("toggle-terminal");
  expect(desktopShortcut({ key: "·", code: "Backquote", control: true })).toBe("toggle-terminal");
  expect(desktopShortcut({ key: "§", code: "Backquote", control: true, mac: true })).toBe(
    "toggle-terminal",
  );
  expect(desktopShortcut({ key: "j", meta: true, mac: true })).toBe("toggle-terminal");
  expect(desktopShortcut({ key: "J", meta: true, mac: true })).toBe("toggle-terminal");

  expect(desktopShortcut({ key: "j", control: true })).toBeUndefined();
  expect(desktopShortcut({ key: "j", control: true, mac: false })).toBeUndefined();
  expect(desktopShortcut({ key: "j", control: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "j", meta: true, mac: false })).toBeUndefined();
  expect(desktopShortcut({ key: "j", meta: true, shift: true, mac: true })).toBeUndefined();
  expect(desktopShortcut({ key: "`", control: true, shift: true })).toBeUndefined();
  expect(desktopShortcut({ key: "`", control: true, alt: true })).toBeUndefined();
  expect(desktopShortcut({ key: "`", control: true, meta: true })).toBeUndefined();
});
