---
title: "What it does"
section: "Browser Use"
order: 1
description: "What Browser Use does in Eta, how a typical task runs, and the main technical choices."
---

Browser Use lets Eta's main agent work in the desktop app's built-in browser tabs. It can open pages, read them, click, fill in forms, and inspect console output, network requests and performance data.

We built it mainly so the agent can check the frontend code it writes. With only files and a terminal, it can run tests and builds, but it cannot see the rendered page or know whether a click caused a console error.

These notes describe the current implementation, why we made these choices, and the limits we know about.

## How a task runs

Take this request: open `localhost:3000`, submit the login form with an empty email, look for errors, then check the layout at phone size.

1. The agent calls `open` and gets a text snapshot of the page. Controls have refs, such as `textbox "Email" [e3]` and `button "Sign in" [e5]`.
2. It calls `click(ref: "e5")`. Eta scrolls the button into view, checks that nothing covers it, and sends the mouse events.
3. Eta waits for loading and requests to settle, then returns what changed on the page, along with new console errors and failed requests.
4. The agent calls `emulate(device: "iphone", screenshot: true)` to look at the page at phone size.

If it finds a problem, it edits the code, reloads the page and checks again.

## Compared with related tools

| Tool                            | Who decides the steps   | How it reads a page                                         | Suited to                                   |
| :------------------------------ | :---------------------- | :---------------------------------------------------------- | :------------------------------------------ |
| Web fetch                       | The model               | HTTP response content                                       | Reading documentation and static pages      |
| Test scripts such as Playwright | Code written in advance | Locators and assertions in the script                       | Repeatable regression tests                 |
| Computer Use                    | The model               | Window screenshots and the system accessibility tree        | Operating desktop apps                      |
| Browser Use                     | The model               | The page's accessibility tree, with screenshots when needed | Checking, operating and debugging web pages |

Browser Use does not replace automated tests. The model may take different steps each time, so behavior that must keep working still belongs in a test.

## Main technical choices

- It uses Eta's own browser tabs instead of starting a headless browser. Users can see the pages the agent opens, sign in themselves, and stop the agent at any time.
- It connects to one tab at a time through Electron's in-process debugger, without opening a remote debugging port.
- The accessibility tree is the main representation of a page. Screenshots are returned on request.
- Each action reports whether its input reached the page, which helps the model decide whether it can retry.
- Site access is checked while an action runs, which covers redirects and pages the user switched to.

## Availability

Only the main agent in a local chat can use Browser Use. Subagents and SSH chats cannot. The floating preview is macOS only; the Stop button in the tab is available on every platform.

## Articles

- [Architecture](/docs/browser-use-architecture/): code layers, the CDP connection, and control of tabs.
- [Reading pages](/docs/browser-use-perception/): snapshots, element refs, updates, iframes and screenshots.
- [Operating pages](/docs/browser-use-interaction/): clicks, forms, and how background tabs behave.
- [Access and user control](/docs/browser-use-security/): site approval, local file previews and stopping the agent.
- [Tool interface and debugging](/docs/browser-use-tooling/): parameters, Code mode, network mocking and performance analysis.
