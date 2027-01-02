import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, test, vi } from "vite-plus/test";
import { BrowserError } from "@eta/browser-use/protocol";
import { debugPage } from "./debugger.ts";

class FakeDebugger extends EventEmitter {
  attached = false;
  attach = vi.fn(() => {
    this.attached = true;
  });
  detach = vi.fn(() => {
    this.attached = false;
    this.emit("detach", {}, "canceled_by_user");
  });
  isAttached = () => this.attached;
  sendCommand = vi.fn(async () => ({ ok: true }));
}

class FakeWebContents extends EventEmitter {
  destroyed = false;
  url = "https://example.com/";
  readonly debugger = new FakeDebugger();
  readonly navigationHistory = {
    getEntryAtIndex: vi.fn(() => ({ url: "about:blank" })),
    removeEntryAtIndex: vi.fn(),
  };
  isDestroyed = () => this.destroyed;
  getURL = vi.fn(() => {
    if (this.destroyed) throw new Error("Object has been destroyed");
    return this.url;
  });
  loadURL = vi.fn(async (nextUrl: string) => {
    this.url = nextUrl;
  });
}

test("debugPage rejects destroyed WebContents before reading URL", async () => {
  const contents = new FakeWebContents();
  contents.destroyed = true;

  await expect(debugPage(contents as unknown as WebContents, () => {})).rejects.toMatchObject({
    name: BrowserError.name,
    code: "target_closed",
  });
  expect(contents.getURL).not.toHaveBeenCalled();
});

test("debugPage removes destroyed and detach listeners on clean detach across repeated sessions", async () => {
  const contents = new FakeWebContents();

  for (let i = 0; i < 15; i++) {
    const transport = await debugPage(contents as unknown as WebContents, () => {});
    expect(contents.listenerCount("destroyed")).toBe(1);
    expect(contents.debugger.listenerCount("message")).toBe(1);
    expect(contents.debugger.listenerCount("detach")).toBe(1);
    transport.detach();
    expect(contents.listenerCount("destroyed")).toBe(0);
    expect(contents.debugger.listenerCount("message")).toBe(0);
    expect(contents.debugger.listenerCount("detach")).toBe(0);
    expect(contents.debugger.isAttached()).toBe(false);
  }
});

test("debugPage isolates throwing event/detach listeners and still detaches the CDP debugger", async () => {
  const contents = new FakeWebContents();
  const transport = await debugPage(contents as unknown as WebContents, () => {});

  const secondEvent = vi.fn();
  transport.onEvent(() => {
    throw new Error("event listener failed");
  });
  transport.onEvent(secondEvent);
  contents.debugger.emit("message", {}, "Page.loadEventFired", { timestamp: 1 });
  expect(secondEvent).toHaveBeenCalledWith("Page.loadEventFired", { timestamp: 1 }, undefined);

  const secondDetach = vi.fn();
  transport.onDetach(() => {
    throw new Error("detach listener failed");
  });
  transport.onDetach(secondDetach);

  expect(() => transport.detach()).not.toThrow();
  expect(secondDetach).toHaveBeenCalledExactlyOnceWith("detached");
  expect(contents.debugger.detach).toHaveBeenCalledOnce();
  expect(contents.debugger.isAttached()).toBe(false);
});
