---
title: "Tool interface and debugging"
section: "Browser Use"
order: 6
description: "The browser tool's parameters and errors, its use in Code mode, and features for network mocking, emulation, audits and performance analysis."
---

## One browser tool

All browser features are in a single `browser` tool, with 33 actions selected by `action`:

| Group                  | Actions                                                                                                                 |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| Tabs and navigation    | `open`, `navigate`, `back`, `forward`, `reload`, `stop`, `tabs`, `show`, `close`                                        |
| Reading and waiting    | `observe`, `wait`                                                                                                       |
| Operating a page       | `click`, `hover`, `drag`, `fill`, `fill_form`, `type`, `press`, `select`, `check`, `scroll`, `upload`, `drop`, `dialog` |
| Scripts and network    | `evaluate`, `logs`, `network`, `mock`                                                                                   |
| Emulation and analysis | `emulate`, `audit`, `record`, `files`, `analyze`                                                                        |

The actions share tabs, screenshots, access rules and an error format, so one tool avoids repeating those definitions. The cost is a long parameter list. JSON Schema alone does not clearly express which fields belong to which action, so Eta also checks the combination before running it.

Browser actions run one at a time and are not replayed automatically after an interrupted task.

## Accepting other parameter names

Models carry over parameter names from other browser tools. When the meaning is clear, Eta converts them before validation:

| From the model             | Converted to                |
| :------------------------- | :-------------------------- |
| `value: "hello"`           | `text: "hello"`             |
| `key: "Cmd+A"`             | `keys: ["Cmd", "A"]`        |
| `fullPage: true`           | `screenshot: "page"`        |
| `ref: "[e12]"`             | `ref: "e12"`                |
| `open(url: "file:///...")` | `open(file: "file:///...")` |

Reading actions ignore extra fields and say so in the result. Other actions refuse them, so the model does not assume that an unsupported parameter took effect.

## Errors

An error contains a code, a message, `applied`, and a suggested next step. Messages are currently in Chinese; this one says that another element covers `e12` and nothing was sent:

```json
{
  "ok": false,
  "error": {
    "code": "target_obscured",
    "message": "元素 e12 被 div#cover “Overlay” 遮挡，没有发送操作"
  },
  "applied": "no",
  "recovery": "Nothing was sent. Close or scroll away what covers the element, then observe again."
}
```

The suggestion depends on the type of error. If a local address does not open, it reminds the model that a server started by a command may have ended with it. If the user stopped the agent, it tells the model to wait for a new instruction and not to control a browser some other way.

## Using it in Code mode

In Standard mode, the model calls one action at a time. In Code mode, it can make several calls from one piece of JavaScript, which suits steps that are already known.

When a page is first opened, its refs are not known yet, so the first script only reads it:

```js
const r = await tools.browser({ action: "open", file: "index.html" });
if (!r.ok) {
  text(r);
  return;
}
text({ snapshot: r.snapshot, problems: r.problems });
```

After seeing the snapshot, the model can use its refs to fill in and submit the form:

```js
const filled = await tools.browser({
  action: "fill_form",
  fields: [
    { ref: "e1", text: "alice@example.com" },
    { ref: "e2", text: "test-password" },
  ],
});
if (!filled.ok || filled.verification?.status !== "satisfied") {
  text(filled);
  return;
}

const r = await tools.browser({ action: "click", ref: "e4", screenshot: true });
if (!r.ok) {
  text(r);
  return;
}
text({
  snapshot: r.snapshot,
  problems: r.problems,
  applied: r.applied,
  dialog: r.dialog,
  blocked: r.blocked,
  unreadable: r.unreadable,
});
if (r.image) image(r.image);
```

Images are returned with `image()`; their base64 data should not be printed as text. If the previous snapshot was not printed, use `snapshot` rather than only the changes in `update`.

## Console and network

After a page is read or operated, `problems` lists console warnings and errors, uncaught exceptions and failed requests that are new since the last read. It shows at most the 5 most recent. `logs` returns the rest, up to the last 200 entries for a page.

`network` lists the last 300 requests and can show the headers and bodies of a single one. Text is limited to 20,000 characters. Requests are recorded once the agent connects to a tab; reload the page to see the ones made while it loads.

`mock` answers matching requests with a given response, which is useful for checking error and empty states:

```json
{
  "action": "mock",
  "pattern": "*/api/orders*",
  "status": 500,
  "body": "{\"error\":\"upstream timeout\"}"
}
```

It also supplies the headers and preflight response that cross-origin requests need. A mocked request that succeeds therefore says nothing about whether the real server's CORS configuration is correct.

## Device and network emulation

`emulate` supports:

- iPhone, Android and iPad presets, or a custom width and height.
- Light and dark color schemes, and reduced motion.
- Offline, slow 3G and fast 3G.
- CPU slowdown, up to 20 times.

A device preset changes the viewport, touch input and user agent, but Chromium still renders the page. It does not replace testing on a real device, especially for Safari compatibility.

Emulation and mocked responses last until they are reset or the task ends.

## Page audit

`audit` runs a set of checks in the current page:

- Accessibility: image alternatives, control names, form labels, heading order, text contrast and more.
- Mobile: viewport settings, touch target size and horizontal overflow.
- SEO and other common problems: title, description, `noindex`, broken images, mixed content and more.

It also returns metrics such as FCP, LCP, CLS and load time, which describe only this page load. The checks are not complete. For example, contrast is not calculated for text over a gradient or an image. An empty list does not mean that the page meets accessibility standards.

## Performance analysis

`record` captures a performance trace, a CPU profile or a heap snapshot and saves it in the session's temporary directory. Traces and CPU profiles stop after at most 30 seconds, and heap snapshots are limited to about 150 MB.

These files are usually too large to give to a model directly, so `analyze` extracts a summary:

- Trace: the number of long tasks, blocking time, and the events that took the most time.
- CPU profile: functions sorted by self time, with their locations.
- Heap snapshot: object counts and sizes by class, the references around one object, or the difference between two snapshots.

Memory growth is not always a leak, so these results are only a starting point for investigation. The analyzers are ported from [OpenCode](https://github.com/anomalyco/opencode), and the source file keeps its MIT license notice.
