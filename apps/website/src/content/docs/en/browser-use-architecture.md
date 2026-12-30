---
title: "Architecture"
section: "Browser Use"
order: 2
description: "How the Browser Use code is divided, how it connects over in-process CDP, and how control of tabs is managed."
---

## Code layers

Browser Use is spread across three packages:

| Location               | Responsibility                                                                                 |
| :--------------------- | :--------------------------------------------------------------------------------------------- |
| `packages/core`        | Defines the `browser` tool; handles arguments, approvals, run ownership and workspace previews |
| `packages/browser-use` | Manages control of tabs, reads and operates pages over CDP, and checks URL access              |
| `apps/desktop`         | Creates and shows tabs; provides the CDP connection, captures, downloads and popups            |

A tool call starts in `core`, passes through `browser-use`, and reaches the page through interfaces that the desktop app implements.

`@eta/browser-use` does not depend on Electron. Three interfaces describe what it needs from the host:

- `BrowserHost` lists, finds, opens and closes tabs.
- `BrowserTab` loads addresses, moves through history, captures the page, changes its displayed size, and reports downloads and popups.
- `CdpTransport` sends CDP commands, receives events, and disconnects.

This lets us test ownership and snapshots without Electron. Supporting another browser would require another `BrowserHost`; the desktop app is the only implementation today.

## In-process CDP

CDP, the Chrome DevTools Protocol, is how Chrome's developer tools talk to the browser. It covers page reading, input, network and performance analysis.

An Electron app can open a remote debugging port for external tools to connect to. We do not, because the port exposes every page in the app, including Eta's own window and its preload bridge.

Instead, we use Electron's `webContents.debugger` and connect only to the tab the agent is working in. Pages run in a separate `persist:eta-browser` partition with sandboxing and context isolation, and without Eta's preload script. Web permission requests, such as camera or location access, are always denied.

Two details matter when connecting:

- A new tab has no document yet, and enabling CDP on it waits forever. Eta loads `about:blank` first and removes it from the history after the first navigation.
- A tab accepts one debugger connection at a time. The previous run may still be restoring the page size, so a new connection waits up to 1.5 seconds and then returns `busy`.

## Control belongs to a run

Control of a tab belongs to one run of the main agent, from the user's message until that task ends. We do not use the thread ID, because a thread has many runs and a late action from one should not affect the next. We do not use the task ID either, because it changes between model generations.

Core identifies the run by its first user input and creates a `RunOwner` object for it:

```ts
export interface RunOwner {
  readonly active: () => boolean;
}
```

`BrowserService` uses this object to track the tabs a run is working in:

- Only one run can control a tab. Others receive `busy` and can open another tab.
- Browser actions within a run happen one at a time.
- The user and other runs can keep using other tabs.
- An agent can close tabs opened by an agent, but not tabs the user opened.
- When the run ends, Eta disconnects and undoes device emulation. The tabs stay open.

Stopping the agent also applies to the current run. A new message starts a new run, which can use the browser again.

## The tab appears before the page loads

When the agent opens a page, Eta creates an empty background tab and waits for the window to list it before loading the address. If the window does not respond within 5 seconds, the call fails and the tab is closed.

The user can therefore see and close the tab even if the page loads slowly or crashes.

## Display is separate from execution

The notice in the tab, its Stop button and the macOS preview are all updated from `BrowserActivity` events. These only say which tab the agent is using, where its pointer is, and when control ends.

If the preview crashes, the task continues, because the tab still has a Stop button.
