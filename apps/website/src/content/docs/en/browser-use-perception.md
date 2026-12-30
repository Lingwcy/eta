---
title: "Reading pages"
section: "Browser Use"
order: 3
description: "How Eta builds page snapshots, assigns element refs, returns updates, and handles iframes and screenshots."
---

## Starting from the accessibility tree

A page can be given to a model as HTML, a screenshot or an accessibility tree. HTML contains many layout tags and class names that have nothing to do with operating the page. Screenshots show how it looks, but they need a model that accepts images and do not reliably convey field values or control states.

By default, Eta uses the browser's accessibility tree. It exists for screen readers and contains the role, name, value and state of each element, which is also useful for operating a page. A processed snapshot looks like this:

```text
- heading "Sign in" level=1
- textbox "Email" [e1] value="alice@example.com" required
- textbox "Password" [e2] required
- checkbox "Remember me" [e3] checked=false
- button "Sign in" [e4]
- link "Forgot password?" [e5]
```

Eta leaves out layout-only nodes and unnamed structure, and removes text that repeats a control's name. A snapshot holds at most 40,000 characters. Beyond that, it returns `truncated: true` so the model does not conclude that a missing element is absent from the page.

The tree has no colors or spacing, so checking a layout still requires a screenshot.

## Clickable elements without a role

Some pages attach click handlers directly to a `div`:

```html
<div style="cursor: pointer" onclick="openDetail()">
  <span>Open card</span>
</div>
```

In the accessibility tree this is an ordinary container, so the model cannot tell that it is clickable. Eta also reads `DOMSnapshot` to find elements with a click listener or a pointer cursor, and shows them as:

```text
- clickable "Open card" [e6]
```

Children inherit `cursor`, so only the outermost element with a pointer cursor is used. Some frameworks attach their listeners to `document` or `body`; those nodes are excluded.

This is a guess. It can miss elements or mark some that do nothing when clicked. If reading `DOMSnapshot` fails, the snapshot still contains what the accessibility tree provides.

## Element refs

Every element that can be operated gets a short ref such as `e12`. The model does not have to write CSS selectors, and changes to class names do not matter.

A ref points to a DOM node in the browser. It stays the same until the page navigates. After that, old refs are invalid and the new page continues from the next number, so an old ref never points to an element on the new page.

If a frontend framework recreates a node, the new node gets a new ref. Using the old one returns `stale_ref`, and the page has to be read again.

## Returning only what changed

Many actions change a small part of the page. Eta compares the two snapshots line by line and returns the lines that were removed, added or changed:

```text
Changes since frame 3a9f1c02:
Removed:
- button "Show details" [e8] collapsed
Added or changed:
(after - heading "Order summary" level=2)
- button "Hide details" [e8] expanded
- text "Shipping: $12.00"
```

It returns the full snapshot in two cases:

- The changes are at least half as long as the full snapshot.
- Only the order changed. Sorting a table leaves every line the same, so a list of additions and removals would suggest that nothing happened.

In Standard mode, the model has seen every previous result, so changes are enough. A Code mode script may not have printed the previous step, so its result contains both the full snapshot and the changes.

When snapshots take up too much of a conversation, Eta leaves older ones out of what it sends to the model. The stored history is not changed.

## Reading part of a page

`observe` can narrow a large page:

- `find` returns lines containing some text, with their parent nodes.
- `interactive` returns only elements that can be operated.
- `ref` returns only what is inside an element.
- `inFrame` returns a single iframe.
- `depth` limits the number of levels.

A partial result does not describe the whole page, so it is not used as the base for the next comparison.

## Iframes

Chromium usually runs a cross-site iframe in a separate process, and the main page's accessibility tree does not include its content. Eta opens a CDP session for each of these iframes and adds their content after the main page:

```text
- iframe [f2] http://localhost:4000/widget
  - button "Confirm" [e9]
- iframe [f3] https://example.com (needs approval to read)
```

If the iframe's site has not been approved, the snapshot shows its origin but not its content.

Pages can contain many advertising iframes, so once 30 frames have been read, Eta stops reading further cross-site iframes.

## Screenshots

To check layout, colors or canvas content, the model can request a screenshot when it reads or operates a page:

- `screenshot: true` captures the visible area.
- `screenshot: "page"` captures the whole page.
- `screenshot: "element"` captures the element given to `observe`.

Eta first checks that the model accepts images and that the user allows them. It then compresses the image to the model's size limits, trying up to three quality levels at decreasing sizes. If the image is still too large, it returns an error.

A screenshot of the visible area can also be used to click by coordinates, for content without refs such as a canvas. Eta converts the coordinates using the actual size of the compressed image, which avoids rounding errors.
