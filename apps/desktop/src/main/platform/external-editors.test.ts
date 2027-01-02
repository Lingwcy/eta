import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  buildEditorArgs,
  buildWindowsCmdLaunch,
  detectInstalledEditors,
  openFileWithEditor,
} from "./external-editors.ts";

test("detects installed editors in deterministic priority order across app bundles and PATH", async () => {
  const existing = new Set(["/Applications/Cursor.app", "/usr/local/bin/code", "/opt/bin/zed"]);
  const editors = await detectInstalledEditors({
    platform: "darwin",
    home: "/Users/tester",
    env: { PATH: "/usr/local/bin:/opt/bin" },
    exists: async (target) => existing.has(target),
  });
  expect(editors).toEqual([
    { id: "vscode", name: "Visual Studio Code" },
    { id: "cursor", name: "Cursor" },
    { id: "zed", name: "Zed" },
  ]);
});

test("formats --goto and colon line/column CLI arguments accurately", () => {
  expect(buildEditorArgs({ goto: "--goto" }, "/repo/a.ts", 42, 8)).toEqual([
    "--goto",
    "/repo/a.ts:42:8",
  ]);
  expect(buildEditorArgs({ goto: "--goto" }, "/repo/a.ts", 10)).toEqual([
    "--goto",
    "/repo/a.ts:10",
  ]);
  expect(buildEditorArgs({ goto: "colon" }, "/repo/a.ts", 15, 2)).toEqual(["/repo/a.ts:15:2"]);
  expect(buildEditorArgs({ goto: "--goto" }, "/repo/a.ts")).toEqual(["/repo/a.ts"]);
});

test("opens files with CLI when present, falls back to macOS open -a, and rejects prototype keys", async () => {
  const spawnDetached = vi.fn(async () => {});
  const exec = vi.fn(async () => ({}));

  await openFileWithEditor("/repo/main.ts", "vscode", 12, 4, {
    platform: "darwin",
    env: { PATH: "/usr/local/bin" },
    exists: async (target) => target === "/usr/local/bin/code",
    spawnDetached,
    exec,
  });
  expect(spawnDetached).toHaveBeenCalledWith("/usr/local/bin/code", [
    "--goto",
    "/repo/main.ts:12:4",
  ]);
  expect(exec).not.toHaveBeenCalled();

  spawnDetached.mockClear();
  await openFileWithEditor("/repo/main.ts", "cursor", 12, 4, {
    platform: "darwin",
    env: { PATH: "" },
    home: "/Users/tester",
    exists: async (target) => target === "/Applications/Cursor.app",
    spawnDetached,
    exec,
  });
  expect(exec).toHaveBeenCalledWith("/usr/bin/open", [
    "-a",
    "/Applications/Cursor.app",
    "/repo/main.ts",
  ]);
  expect(spawnDetached).not.toHaveBeenCalled();

  for (const invalidId of ["constructor", "__proto__", "toString", "missing-editor"]) {
    await expect(
      openFileWithEditor("/repo/main.ts", invalidId, undefined, undefined, {
        platform: "darwin",
        exists: async () => true,
      }),
    ).rejects.toThrow();
  }
});

test("Windows editor discovery prefers .exe/.cmd/.bat over extensionless POSIX shims", async () => {
  const spawnDetached = vi.fn(async () => {});
  const existing = new Set([
    "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code",
    "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
    "C:\\Tools\\zed\\zed.exe",
    "C:\\Tools\\zed\\zed.cmd",
    "C:\\OnlyPosix\\cursor",
  ]);

  const detected = await detectInstalledEditors({
    platform: "win32",
    env: {
      PATH: [
        "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin",
        "C:\\Tools\\zed",
        "C:\\OnlyPosix",
      ].join(";"),
    },
    exists: async (target) => existing.has(target),
  });
  expect(detected).toEqual([
    { id: "vscode", name: "Visual Studio Code" },
    { id: "zed", name: "Zed" },
  ]);

  await openFileWithEditor("C:\\repo\\main.ts", "vscode", 7, 3, {
    platform: "win32",
    env: { PATH: "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin" },
    exists: async (target) => existing.has(target),
    spawnDetached,
  });
  expect(spawnDetached).toHaveBeenCalledWith(
    "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
    ["--goto", "C:\\repo\\main.ts:7:3"],
  );

  spawnDetached.mockClear();
  await openFileWithEditor("C:\\repo\\main.ts", "zed", 7, 3, {
    platform: "win32",
    env: { PATH: "C:\\Tools\\zed" },
    exists: async (target) => existing.has(target),
    spawnDetached,
  });
  expect(spawnDetached).toHaveBeenCalledWith("C:\\Tools\\zed\\zed.exe", ["C:\\repo\\main.ts:7:3"]);

  // Case-insensitive `Path` key and quoted PATH segments are resolved cleanly on Windows.
  const caseAndQuoted = await detectInstalledEditors({
    platform: "win32",
    env: {
      Path: '"C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin"; "C:\\Tools\\zed"',
    },
    exists: async (target) => existing.has(target),
  });
  expect(caseAndQuoted).toEqual([
    { id: "vscode", name: "Visual Studio Code" },
    { id: "zed", name: "Zed" },
  ]);
});

test("default filesystem existence check ignores directories matching editor command names in PATH", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eta-editor-dir-check-"));
  try {
    await mkdir(join(dir, "code"));
    const editors = await detectInstalledEditors({
      platform: "linux",
      env: { PATH: dir },
    });
    expect(editors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildWindowsCmdLaunch wraps .cmd launchers via cmd.exe safely and rejects un-escapable characters", () => {
  const launch = buildWindowsCmdLaunch(
    "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd",
    ["--goto", "C:\\R&D (1)\\100% file.ts:12:4"],
    { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  );
  expect(launch).toEqual({
    command: "C:\\Windows\\System32\\cmd.exe",
    args: [
      "/d",
      "/s",
      "/c",
      '"C:\\Program^ Files\\Microsoft^ VS^ Code\\bin\\code.cmd ^"--goto^" ^"C:\\R^&D ^(1^)\\100^% file.ts:12:4^""',
    ],
    windowsVerbatimArguments: true,
  });

  expect(() => buildWindowsCmdLaunch("C:\\bin\\code.cmd", ['C:\\a"&calc.ts'])).toThrow();
  expect(() => buildWindowsCmdLaunch("C:\\bin\\code.cmd", ["C:\\a\ncalc.ts"])).toThrow();
  expect(() => buildWindowsCmdLaunch("C:\\bin\\code.cmd", ["C:\\a\rcalc.ts"])).toThrow();
  expect(() => buildWindowsCmdLaunch("C:\\bin\\code.cmd", ["C:\\a\0calc.ts"])).toThrow();
  expect(() => buildWindowsCmdLaunch('C:\\bin\\"code.cmd', ["C:\\a.ts"])).toThrow();
});
