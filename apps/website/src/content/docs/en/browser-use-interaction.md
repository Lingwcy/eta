---
title: "Operating pages"
section: "Browser Use"
order: 4
description: "How Eta handles clicks, forms and dragging, how it reports results, and how Electron's background tabs behave."
---

## Did the input reach the page?

Whether a failed action can be retried depends on whether its input reached the page. If a parameter was wrong, the page did not change and the model can correct it and retry. If the click was sent and only the wait for its result timed out, retrying could submit a form twice.

Results and errors therefore contain an `applied` field:

| Value     | Meaning                                                                        | What to do next                                       |
| :-------- | :----------------------------------------------------------------------------- | :---------------------------------------------------- |
| `no`      | No input was sent, including when a control was already in the requested state | Correct the call or continue, depending on the result |
| `yes`     | The input was delivered                                                        | Read the new page state; do not repeat the action     |
| `unknown` | Something failed after input started, so the outcome is uncertain              | Read the page again before deciding                   |

Parameters, the target element and anything covering it are checked before input is sent. The state becomes `unknown` just before the first event and `yes` when the action completes.

Sometimes an action succeeds but the page cannot be read afterwards, for example when a link leads to a page that fails to load. The result is still `applied: "yes"`, with the reason in `unreadable`.

`yes` only means that the input was delivered. The model still has to check the page to see whether it had the intended result.

## Clicking

A click on a ref goes through these steps:

1. Check the element type. File inputs and dropdown lists open system UI that CDP cannot control, so the model is told to use `upload` or `select`. Disabled controls are also refused here.
2. Scroll the element into view. For an element in a cross-site iframe, the outer page is scrolled first.
3. Wait until the element stops moving, so that an animation does not cause a missed click.
4. Check which element is on top at that point. The target's children and pseudo-elements count as a hit, as does its associated `label`.
5. Send the mouse move, press and release events.

Eta waits up to about 1 second for an element that is moving or covered. If it is still covered, no click is sent and the error gives the tag, ID and text of the element in the way.

Clicking by coordinates requires the `frameId` of the screenshot. It becomes invalid as soon as the page is operated again or navigates, which prevents clicks based on an old screenshot.

## Forms and other input

- `fill` replaces a field's text and reads the value back. If the page changed or rejected the input, Enter is not pressed even with `enter: true`.
- `select` and `check` read the current state first and do nothing if it already matches. If `select` cannot find an option, it lists the available ones.
- `fill_form` checks that every element exists before filling them in order. It is not a transaction: if a field is not accepted, the ones before it stay filled.
- `upload` can set a file input directly. It can also click a custom upload button, intercept the page's request for a file chooser and supply the files, without opening a system dialog.
- `drag` supports HTML drag and drop as well as sortable lists that follow the mouse. Eta prevents Chromium from starting a system drag, which would affect the user's mouse.
- `press` checks the whole key combination, then sends modifiers first. Key-up events are sent when it finishes or is interrupted.

There is no general way to verify actions such as `click`, `type` and `drag`. Their `verification` is `unverified`, and the model judges the result from the page.

## Waiting for the page

After delivering an action, Eta waits briefly for the page to react. If the page starts loading, it waits up to 8 seconds. It then allows up to 1.5 seconds for new requests to finish and checks that no others start right after.

WebSocket and EventSource connections stay open and are not waited for. At the time limit, Eta returns the page as it is. For slower updates, the model can use `wait` for a text, element or address.

When a page opens a dialog such as `alert` or `confirm`, many CDP commands stop responding. Eta watches for dialogs while it waits for commands and returns the dialog's content as soon as one appears. The model answers it with `dialog`.

## How background tabs behave

The agent's tabs are usually in the background. We ran into the following with Electron 44; other versions may differ.

### Size and focus

A page that was never shown is 0×0 and has no focus, and input commands to it never return. Eta gives new tabs an initial size of 1280×800 and turns on CDP's focus emulation.

### Screenshots

A still background page produces no new frames, so `Page.captureScreenshot` waits forever. Eta uses Electron's `capturePage` instead, after waiting for two animation frames. Without that wait, the picture may show the page before the action.

Just after a size change, `capturePage` can also return a picture at the old size, so Eta checks its aspect ratio. If Eta's window is minimized or hidden, a resized page is not painted, and the screenshot times out after 3 seconds with an explanation.

### Whole-page screenshots

CDP's whole-page capture waits forever in the same way. Eta temporarily makes the viewport as tall as the page and restores it afterwards.

Elements sized in `vh` grow with the viewport and make the page longer still. Eta records element heights first, fixes the ones that grow with the viewport, and restores their styles after the capture. A picture is limited to 16,384 pixels in height and 16 million pixels in total; longer pages are cut off.

### Cross-site iframes

For a short time after an iframe moves, Chromium drops input sent to it, as protection against clickjacking. Clicks forwarded by the main page may also land where the iframe was before scrolling.

Eta sends clicks directly to the iframe's own CDP session. Dragging has to go through the main page, so Eta triggers a paint and waits 600 milliseconds first.

### Coordinates under device emulation

If an emulated device is larger than the panel, Eta draws it smaller. Mouse positions must then be scaled to the displayed size, while scroll distances and drop positions still use page coordinates.

Separately, `DOM.getNodeForLocation` counts from the top of the document, so the scroll offset has to be added before calling it.

### Restoring the page size

After device emulation ends, a background page returns to its real size only once it is painted again. Eta triggers a paint before disconnecting and waits up to 1 second.

## Checking against a real browser

Tests with a simulated CDP connection cannot find these problems, so we have a separate script:

```bash
node apps/desktop/scripts/verify-browser-use.mjs
```

It starts a hidden Electron window with a temporary profile and uses local test pages to check clicks, forms, iframes, dragging, device emulation and screenshots. It does not run in CI, so it has to be run by hand after changing this code.
