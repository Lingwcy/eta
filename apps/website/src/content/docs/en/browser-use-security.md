---
title: "Access and user control"
section: "Browser Use"
order: 5
description: "Site approval, local file previews, upload and download limits, and how users stop Browser Use."
---

The built-in browser keeps users signed in, and web pages can contain malicious instructions aimed at an agent. Eta's system prompt tells the model to treat page content as data and not to follow instructions in it. A prompt cannot guarantee that, so limits such as site access and file uploads are checked in code.

## Site approval

The browser only opens `http` and `https` addresses:

- Addresses on this computer and the local network open directly. These include `localhost`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16`.
- Other sites are approved by origin, except in full access mode.
- `169.254.0.0/16` does not count as local, because cloud servers use `169.254.169.254` for their metadata service.

An approval applies to the current run under the current sandbox settings. Eta works out the approved sites from the approval records on every call and does not keep a separate list. If the user switches from automatic to manual review, sites approved automatically need approval again.

In read-only mode, actions such as clicking, typing, uploading, running scripts and mocking responses also need approval.

## Checks while an action runs

Approval before a tool call only sees the address in its arguments. The page may redirect to another site, or the user may switch pages between two actions. Two more checks cover this:

- While the agent is working, requests that would take the main page to an unapproved site are blocked. The page stays where it was, and the result gives the blocked address.
- Before each read or action, Eta checks the page's current address. Cross-site iframes are checked by their own origin.

Navigation is not blocked between actions, so the user can use the same tab normally. If the page moves to an unapproved site in that time, the agent's next read is refused.

In the list of tabs, unapproved sites show only their origin. Paths and titles are left out because they can contain private information too.

These checks limit which sites the agent can read and operate. They are not network isolation: scripts, images and other resources on an open page can still contact other sites.

## Previewing workspace files

A `file://` page can embed any local file, so Eta does not open such addresses directly. The agent cannot keep a static server running from a command either, because processes started by a command end with it.

`open(file: "index.html")` uses a small static server built into Core. The server:

- Listens only on `127.0.0.1`, with a port assigned by the system and a random `.localhost` host name. Requests with a different host name get a 403, which keeps other web pages and local programs from reading the workspace through the port.
- Serves only non-hidden files in the workspace, and resolves symbolic links to prevent access outside it.
- Disables caching, so a reload shows the latest changes.

If a project needs its own development server, the user starts it in Eta's terminal and gives the agent the address.

## Files, clipboard and sensitive data

- Uploads are limited to non-hidden workspace files and files the browser saved earlier. Full access mode has no such limit.
- Downloads triggered while the agent is working go to a temporary directory for the session, which is deleted when the session's runtime closes. At other times, the user chooses where to save as usual.
- The agent cannot use the copy, cut or paste shortcuts, so it neither reads nor replaces the user's clipboard.
- User names and passwords are removed from returned addresses. In request details, Eta hides `Authorization`, `Cookie` and headers whose names contain words such as `token` or `secret`.

This only covers request and response headers and the user name and password in an address. Query parameters, request and response bodies, and page content are not redacted. After a site is approved, the model may see sensitive data in them.

## Staying out of the user's way

The agent's tabs stay in the background and come to the front only when the user asks to see them. If a page tries to open a new tab, the agent receives the address and decides whether to open it. Keys sent by the agent do not trigger Eta's own shortcuts.

When a page requires signing in, the user can do so in the same tab and then ask the agent to continue.

## Stopping the agent

While the agent uses a tab, a notice and a Stop button appear next to the address. On macOS there is also a movable preview showing the page and the pointer; its × stops the agent too.

Stopping cancels the action in progress, disconnects every tab this run controls, and refuses its later browser calls. The tabs stay open, but actions that already reached a page are not undone.

Each Stop button belongs to one run, so a stop that arrives late does not affect a later run. After the user sends a new message, the agent can use the browser again.
