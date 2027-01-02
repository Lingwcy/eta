import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  windows: [] as {
    webContents: {
      id: number;
      emit(event: string, ...args: unknown[]): boolean;
      send: ReturnType<typeof vi.fn>;
      setWindowOpenHandler: ReturnType<typeof vi.fn>;
    };
    loadURL: ReturnType<typeof vi.fn>;
    close(): void;
  }[],
  managers: new Map<
    number,
    { command: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }
  >(),
  libraryListener: undefined as (() => void) | undefined,
  service: {
    threadFile: vi.fn(),
    resolveWorkspaceFilePath: vi.fn(),
    renameThread: vi.fn(),
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => patch),
    runningSessionCount: vi.fn(() => 0),
    close: vi.fn(async () => {}),
    subscribeLibrary: vi.fn(),
    subscribeSettings: vi.fn(() => () => {}),
    subscribeSchedules: vi.fn(),
    openSkillsDirectory: vi.fn(),
    library: vi.fn(async () => ({ settings: {} })),
  },
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  appQuit: vi.fn(),
  showMessageBox: vi.fn(async () => ({ response: 0 })),
  openDirectory: undefined as ((path: string) => Promise<void>) | undefined,
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn(), openExternal: vi.fn() },
}));
vi.mock("./main/bootstrap.ts", () => ({
  createDesktopApplication: async (...args: unknown[]) => {
    state.openDirectory = args[6] as (path: string) => Promise<void>;
    return state.service;
  },
}));
vi.mock("./main/platform/shell-path.ts", () => ({
  resolveShellPath: async () => undefined,
}));
vi.mock("./main/browser/electron.ts", () => ({
  decodeBrowserCommand: (command: unknown) => command,
  createWindowBrowser: (window: { webContents: { id: number } }) => {
    const manager = { command: vi.fn(() => window.webContents.id), dispose: vi.fn() };
    state.managers.set(window.webContents.id, manager);
    return manager;
  },
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      id: state.windows.length + 1,
      send: vi.fn(),
      isDestroyed: () => this.destroyed,
      setWindowOpenHandler: vi.fn(),
    });
    destroyed = false;
    loadURL = vi.fn(async () => {});
    show = vi.fn();
    focus = vi.fn();
    constructor() {
      super();
      state.windows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    close() {
      this.destroyed = true;
      this.emit("closed");
      this.webContents.emit("destroyed");
    }
    static getAllWindows() {
      return state.windows.filter((window) => !(window as Window).destroyed);
    }
    static getFocusedWindow() {
      return this.getAllWindows()[0] ?? null;
    }
    static fromWebContents(contents: { id: number }) {
      return this.getAllWindows().find((window) => window.webContents.id === contents.id);
    }
  }
  return {
    BrowserWindow: Window,
    nativeTheme: Object.assign(new EventEmitter(), {
      themeSource: "system",
      shouldUseDarkColors: false,
    }),
    app: {
      isPackaged: false,
      requestSingleInstanceLock: () => true,
      whenReady: async () => {},
      getAppPath: () => "/eta",
      getPath: () => "/eta/data",
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        state.appListeners.set(event, listener);
      }),
      quit: state.appQuit,
    },
    shell: state.shell,
    dialog: { showErrorBox: vi.fn(), showMessageBox: state.showMessageBox },
    ipcMain: {
      handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) =>
        state.handlers.set(channel, handler),
      on: vi.fn(),
      off: vi.fn(),
    },
  };
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  vi.stubEnv("ETA_WEB_URL", undefined);
  vi.resetModules();
  state.windows.length = 0;
  state.handlers.clear();
  state.managers.clear();
  state.appListeners.clear();
  state.appQuit.mockReset();
  state.showMessageBox.mockReset().mockResolvedValue({ response: 0 });
  state.service.runningSessionCount.mockReset().mockReturnValue(0);
  state.service.close.mockReset().mockResolvedValue(undefined);
  state.service.updateSettings
    .mockReset()
    .mockImplementation(async (patch: Record<string, unknown>) => patch);
  state.service.threadFile.mockReset().mockResolvedValue("/eta/data/sessions/one/main.jsonl");
  state.service.resolveWorkspaceFilePath.mockReset().mockResolvedValue("/eta/workspace/main.ts");
  state.shell.showItemInFolder.mockReset();
  state.service.subscribeLibrary.mockReset().mockImplementation((listener: () => void) => {
    state.libraryListener = listener;
    return () => {
      state.libraryListener = undefined;
    };
  });
  state.service.subscribeSchedules.mockReset().mockReturnValue(() => {});
  state.service.renameThread.mockReset().mockImplementation(async () => {
    state.libraryListener?.();
    return { id: "one", title: "Renamed" };
  });
  state.shell.openPath.mockReset().mockResolvedValue("");
  state.shell.openExternal.mockReset().mockResolvedValue(undefined);
  state.service.openSkillsDirectory
    .mockReset()
    .mockImplementation((path: string) => state.openDirectory!(path));
  await import("./main.ts");
  await vi.waitFor(() => expect(state.windows).toHaveLength(1));
});

test("packaged renderer navigation rejects matching paths on untrusted schemes and hosts", () => {
  const window = state.windows[0]!;
  const target = new URL(window.loadURL.mock.calls[0]![0] as string);
  for (const url of [
    "https://attacker.invalid" + target.pathname,
    "http://127.0.0.1:3000" + target.pathname,
    "file://attacker.invalid" + target.pathname,
    "data:" + target.pathname,
    "file:///etc/passwd",
    "not a URL",
  ]) {
    const event = { preventDefault: vi.fn() };
    expect(() => window.webContents.emit("will-navigate", event, url)).not.toThrow();
    expect(event.preventDefault, url).toHaveBeenCalledOnce();
  }
  for (const suffix of ["", "?thread=one", "#settings", "?thread=one#settings"]) {
    const event = { preventDefault: vi.fn() };
    window.webContents.emit("will-navigate", event, target.href + suffix);
    expect(event.preventDefault, suffix).not.toHaveBeenCalled();
  }
});

test("development renderer navigation stays within the configured server origin", async () => {
  vi.stubEnv("ETA_WEB_URL", "http://localhost:5173");
  const { createDesktopWindows } = await import("./main/windows.ts");
  const windows = createDesktopWindows(
    () => {},
    () => false,
    () => ({ preference: "light", resolved: "light", revision: 0 }),
  );
  windows.open("dev-thread");
  const window = state.windows.at(-1)!;
  for (const [url, blocked] of [
    ["http://localhost:5173/?thread=two", false],
    ["http://localhost:5173/other", false],
    ["https://localhost:5173/", true],
    ["http://localhost:5174/", true],
    ["http://attacker.invalid:5173/", true],
  ] as const) {
    const event = { preventDefault: vi.fn() };
    window.webContents.emit("will-navigate", event, url);
    expect(event.preventDefault.mock.calls.length, url).toBe(blocked ? 1 : 0);
  }
  windows.dispose();
});

test("message links open externally from every window without creating an Electron popup", async () => {
  const first = state.windows[0]!;
  await call("eta:thread-window", first, "one");
  for (const window of state.windows) {
    const open = window.webContents.setWindowOpenHandler.mock.calls[0]![0];
    for (const url of [
      "https://example.com/market?q=eta#prices",
      "http://localhost:3000",
      "mailto:hello@example.com",
    ]) {
      expect(open({ url })).toEqual({ action: "deny" });
      expect(state.shell.openExternal).toHaveBeenLastCalledWith(new URL(url).href);
    }
    state.shell.openExternal.mockClear();
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,test",
      "eta://command",
    ]) {
      expect(open({ url })).toEqual({ action: "deny" });
    }
    expect(state.shell.openExternal).not.toHaveBeenCalled();
  }
  expect(state.windows).toHaveLength(2);
});

async function call(channel: string, sender: { webContents: { id: number } }, ...args: unknown[]) {
  return state.handlers.get(channel)!({ sender: sender.webContents }, ...args);
}

test("a thread opens in a separate window and browser commands remain scoped to their window", async () => {
  const first = state.windows[0]!;
  expect(await call("eta:thread-window", first, "one")).toEqual({ ok: true, value: undefined });
  const second = state.windows[1]!;
  expect(new URL(second.loadURL.mock.calls[0]![0]).searchParams.get("thread")).toBe("one");
  expect(await call("browser:command", first, { type: "list" })).toEqual({
    ok: true,
    value: first.webContents.id,
  });
  expect(await call("browser:command", second, { type: "list" })).toEqual({
    ok: true,
    value: second.webContents.id,
  });
  const otherManager = state.managers.get(second.webContents.id)!;
  first.close();
  expect(otherManager.dispose).not.toHaveBeenCalled();
  expect(await call("browser:command", second, { type: "list" })).toEqual({
    ok: true,
    value: second.webContents.id,
  });
});

test("default file opening surfaces OS errors and a missing thread cannot open a new window", async () => {
  const first = state.windows[0]!;
  state.shell.openPath.mockResolvedValueOnce("No associated application");
  const reply = await call("eta:thread-file", first, "one", "default");
  expect(reply).toMatchObject({ ok: false, error: { message: "No associated application" } });
  expect(state.shell.openPath).toHaveBeenCalledWith("/eta/data/sessions/one/main.jsonl");
  state.service.threadFile.mockRejectedValueOnce(new Error("Missing thread"));
  expect(await call("eta:thread-window", first, "missing")).toMatchObject({ ok: false });
  expect(state.windows).toHaveLength(1);
});

test("skill directories open in the file manager and operating system errors reach the client", async () => {
  const window = state.windows[0]!;
  const command = { type: "open-skills-directory", path: "/eta/skills" };
  expect(await call("eta:command", window, command)).toEqual({ ok: true, value: undefined });
  expect(state.shell.openPath).toHaveBeenCalledWith("/eta/skills");
  state.shell.openPath.mockResolvedValueOnce("File manager unavailable");
  expect(await call("eta:command", window, command)).toMatchObject({
    ok: false,
    error: { message: "File manager unavailable" },
  });
});

test("successful thread mutations notify every open window to refresh its catalog", async () => {
  const first = state.windows[0]!;
  await call("eta:thread-window", first, "one");
  const second = state.windows[1]!;
  expect(
    await call("eta:command", first, { type: "rename", id: "one", title: "Renamed" }),
  ).toMatchObject({ ok: true });
  expect(first.webContents.send).toHaveBeenCalledWith("eta:library-changed");
  expect(second.webContents.send).toHaveBeenCalledWith("eta:library-changed");
});

test("background title publication refreshes all windows without an IPC mutation", async () => {
  const first = state.windows[0]!;
  await call("eta:thread-window", first, "one");
  const second = state.windows[1]!;
  first.webContents.send.mockClear();
  second.webContents.send.mockClear();
  state.libraryListener?.();
  expect(first.webContents.send).toHaveBeenCalledWith("eta:library-changed");
  expect(second.webContents.send).toHaveBeenCalledWith("eta:library-changed");
});

test("eta:open-external-url allows only http, https, and mailto protocols", async () => {
  const window = state.windows[0]!;
  expect(
    await call("eta:open-external-url", window, "https://github.com/Lingwcy/eta/pull/648"),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  expect(state.shell.openExternal).toHaveBeenLastCalledWith(
    "https://github.com/Lingwcy/eta/pull/648",
  );

  state.shell.openExternal.mockClear();
  for (const unsafe of ["file:///etc/passwd", "javascript:alert(1)", "not a url", ""]) {
    expect(await call("eta:open-external-url", window, unsafe)).toMatchObject({ ok: false });
  }
  expect(state.shell.openExternal).not.toHaveBeenCalled();
});

test("eta:open-file-target validates inputs, checks existence, and invokes reveal/default handlers", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(tmpdir(), "eta-open-file-"));
  const file = path.join(dir, "sample.ts");
  await writeFile(file, "export const ok = true;\n", "utf8");
  try {
    const window = state.windows[0]!;
    state.service.resolveWorkspaceFilePath.mockResolvedValue(file);

    expect(
      await call("eta:open-file-target", window, {
        workspaceId: "ws-1",
        path: "sample.ts",
        mode: { kind: "reveal" },
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(state.service.resolveWorkspaceFilePath).toHaveBeenLastCalledWith("sample.ts", "ws-1");
    expect(state.shell.showItemInFolder).toHaveBeenCalledWith(file);

    expect(
      await call("eta:open-file-target", window, {
        path: "sample.ts",
        mode: { kind: "default" },
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(state.shell.openPath).toHaveBeenCalledWith(file);

    expect(
      await call("eta:open-file-target", window, {
        path: "sample.ts",
        mode: { kind: "editor", editorId: "constructor" },
      }),
    ).toMatchObject({ ok: false });

    expect(
      await call("eta:open-file-target", window, {
        path: "sample.ts",
        line: 0,
        mode: { kind: "reveal" },
      }),
    ).toMatchObject({ ok: false, error: { code: "InvalidInput" } });

    state.service.resolveWorkspaceFilePath.mockResolvedValueOnce(path.join(dir, "missing.ts"));
    expect(
      await call("eta:open-file-target", window, {
        path: "missing.ts",
        mode: { kind: "reveal" },
      }),
    ).toMatchObject({ ok: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("before-quit confirms when local chats are running and honors settings toggle", async () => {
  const window = state.windows[0]!;
  const beforeQuit = state.appListeners.get("before-quit");
  expect(beforeQuit).toBeTypeOf("function");

  state.service.runningSessionCount.mockReturnValue(2);
  state.showMessageBox.mockResolvedValueOnce({ response: 0 });

  const canceledEvent = { preventDefault: vi.fn() };
  beforeQuit!(canceledEvent);
  expect(canceledEvent.preventDefault).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(state.showMessageBox).toHaveBeenCalledOnce());
  expect(state.service.close).not.toHaveBeenCalled();
  expect(state.appQuit).not.toHaveBeenCalled();

  // Disabling confirmQuitWhileRunning through IPC allows quitting without a confirmation dialog.
  expect(
    await call("eta:command", window, {
      type: "settings",
      patch: { confirmQuitWhileRunning: false },
    }),
  ).toMatchObject({ ok: true });

  const confirmedEvent = { preventDefault: vi.fn() };
  beforeQuit!(confirmedEvent);
  expect(confirmedEvent.preventDefault).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(state.appQuit).toHaveBeenCalledOnce());
  expect(state.service.close).toHaveBeenCalledOnce();
  expect(state.showMessageBox).toHaveBeenCalledOnce();
});
