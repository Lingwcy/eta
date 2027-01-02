# Working with Eta

English · [简体中文](desktop.zh-CN.md)

For installation and your first task, see the [README](../../README.md).

## Continue chats on your phone

In **Settings → Mobile**, enable LAN, Tailscale, or both, then select **Pair a device**. Choose **Connect desktop** in Eta Mobile to scan it. Only pair a trusted phone: it can read and control local chats, and new chats default to full access. Keep the computer awake and Eta running. Turn off access or remove a paired device in the same settings panel.

## Interface language

Use **Settings → Application → Appearance → 语言 / Language** to choose **简体中文** or **English**. Changes apply immediately to all Eta windows and persist after restarting. This changes the interface language; existing chat content and the agent's response language are unaffected.

## Visual mode

In **Settings → Appearance → Visual mode**, choose **System**, **Light**, or **Dark**. System is the default; an explicit light or dark choice stays fixed when the system appearance changes. Saving applies to all Eta windows and survives a restart. You can return to System at any time. This is a local desktop preference and does not change remote Bot settings.

Chats carry a small touch of the season, such as falling snow and a snowman on the message box in winter. The snow only falls in a new chat; what sits on the message box stays with the conversation, and is worth a click or two. The season follows your date and time zone; use **Settings → Appearance → Seasonal scene** to keep one season or turn it off.

## Use Antigravity locally

Install and sign in to `agy` on this computer, then restart Eta and choose an **Antigravity** model in a local chat. You can attach images, animated GIFs, and MP4 videos natively, choose a thinking level on supported models and continue the same native session after restarting Eta. If the CLI does not support image or video input over ACP, update `agy` and resend the message.

Antigravity runs its own tools and enforces its own permissions. Read-only selects its Plan mode, not an operating-system sandbox. Workspace write lets it edit workspace files. When it requests permission, review the action and approve once or deny it. Full access skips permission prompts. If you set `agy` itself to always proceed, it does not ask in any mode.

Type `/` in the message box to see the selected agent’s own commands, for example Antigravity’s `/swarm`. Choosing one puts it in the message; add your request after it and send. A command only works at the start of a message.

Subagents and swarm workers appear under the step that started them, with their own tool calls, status and permission requests. If the saved Antigravity session is gone, Eta continues in a new one with the chat's history.

### Other local agents

Eta also finds these agents when they are installed and signed in on this computer; restart Eta after installing one: Gemini CLI, GitHub Copilot, Cursor, OpenCode, Kilo Code, MiMo Code, Grok, Hermes, Kimi, Qwen Code, Kiro, Goose, Droid, Auggie, Cline, Devin, CodeBuddy, Qoder CN, MiniMax Code and OMP. An agent may show only its default model until it has reported its list. Each agent applies the selected permission mode with its own controls, so review what it asks for.

## Custom API and relay providers

In **Settings → API key sign-in**, choose **Custom** (or **Add custom**) to connect a third-party API endpoint or relay service directly without Magpie. Choose the wire protocol (**OpenAI Responses**, **OpenAI Chat Completions**, **Anthropic Messages**, or **Google Gemini**), enter the base URL and API key, and optionally open **Advanced** to set a custom model catalog URL, custom HTTP headers, or the Anthropic auth header format.

Use **Fetch models** to discover models from `/models` or **Test connection** to verify a model call before saving; you can also add manual model IDs when an endpoint does not list them. Saved custom providers appear under **Eta** in the model picker and can be refreshed, edited, or deleted from **Settings → API key sign-in**. Credentials and sensitive header values stay on this computer and are preserved when editing unless replaced or cleared.

## Use Magpie routing

Set Eta up on Magpie’s Agents page — connect it and choose the models and routing groups it may see — then fully quit and reopen Eta. Magpie reaches Eta through its Eta agent plugin, which Magpie installs separately from Eta. The model picker adds a **Magpie** group with the models and routing groups Magpie makes available to Eta. Select an entry to use it; no additional address or key setup is needed in Eta. Your existing model sources and current selection stay unchanged.

Keep Magpie running on the same computer. Restart Eta after changing its integration configuration or disconnecting it in Magpie. After changing the gateway port, reapply Eta’s Magpie provider in Magpie before restarting Eta. If Magpie is unavailable, Eta does not silently switch to a direct provider; select an existing model yourself if needed. This integration applies to local chats, not models configured on a remote Bot.

## Subscription quotas

Sign in under **Settings → Account login**, then hover over or focus the quota ring beside a supported service to see its remaining allowances and time until reset. Click the ring to refresh. A single allowance uses the full ring; multiple allowances use separate colored arcs, each filled in proportion to its remaining amount. Currently supported: OpenAI Codex (legacy) and GitHub Copilot accounts on github.com. The newer OpenAI ChatGPT subscription login cannot share Codex's quota query and does not show an allowance yet. Signed-out services and services without quota support show no quota section.

In a local chat or unsent draft, the navigation rail also shows the selected model’s subscription quota in place of the Eta icon. It follows chat and model changes, checks again about a minute after each reading while the app is visible, and checks when you return to the app. Hover or focus for details; click to refresh. Without a supported local account, including in cloud chats, the Eta icon remains.

These are provider-reported readings for accounts signed in on this computer, not chat token totals. A failed refresh may retain an older reading with its update time; reaching a reset time does not refresh the reading automatically. Connections saved before this feature need one new sign-in to enable quota viewing.

## Chats and local data

Keep reference pages alongside your chats: open a web tab with **Cmd/Ctrl+T**, then enter a URL or search in its address bar.

**New chat (新聊天)** inherits the current chat's workspace and reuses an unsent chat for that workspace when available, preserving its draft. From web or settings tabs, it uses the most recent chat context. Switching tabs preserves each chat's draft; closing a chat tab keeps its history and lets an admitted task continue. To start a chat in a specific project, hover over its row in the sidebar and use **+**. Press **Cmd+K** (Ctrl+K on Windows) from any tab to search chats, run quick actions, switch visual mode, or jump to settings, or **Cmd+F** (Ctrl+F on Windows) inside a chat to find text across the full conversation (`Enter` / `Shift+Enter` or `Cmd/Ctrl+G` steps through matches). Use **Cmd/Ctrl+W** to close a tab and **Cmd/Ctrl+Shift+T** to reopen it.

You can send a message while **Choose a project** is shown. Eta creates a separate temporary workspace for that chat and keeps its files across restarts until the chat is permanently deleted. Before the first message, hover over the project name to change it, or use its clear action or **Work without a project** in the project menu. Clearing the project preserves your draft and attachments. New chats from a chat without a project also start without one.

Use the sidebar bell to find chats across projects by their latest successfully sent input. The order is saved on this computer; opening chats and background task updates leave it unchanged. Click the bell again to return to projects.

Right-click a saved chat to pin or unpin it at the top of the sidebar, rename it, change its project grouping, export or copy it as Markdown, archive or restore it, open it in another Eta window, or permanently delete its local history. Deleting first stops the chat and its child tasks, then removes the history. Changing project grouping does not change the directory where the agent executes work. **Open with (打开方式)** opens the main JSONL transcript in the default or a selected application; use a text editor to inspect it. Right-click a project or worktree in the sidebar to start a new chat, open an embedded terminal in that folder, open the folder in an installed editor or file manager, or copy its path.

Use **Settings → Application → Storage (设置 → 应用 → 存储)** to check local session usage and locate session folders for inspection or backup.

Back up the entire session directory, not just the main JSONL transcript. Subagents share that transcript, and task recovery also needs the adjacent state files. Reopening unfinished work requires an explicit resume or stop.

## Desktop notifications

Eta sends a system notification when a background chat finishes responding, encounters an error, or waits for your approval or answer. Clicking a notification brings Eta forward and opens that chat. Background chats that finish or fail also keep an unread indicator in the sidebar and tab bar until you view them, and you can right-click any saved chat to mark it read or unread. Chats you are already viewing in the focused window do not notify, and focusing a chat clears its open notification.

Turn desktop notifications or notification sounds on or off in **Settings → Conversations**.

Eta also asks for confirmation before quitting while local chats are still running; you can turn this safeguard off in **Settings → Conversations**.

## Context mentions, slash commands, and attachments

Type **@** at the start of a message or after a space to attach workspace context without copying paths manually:

- **Files and folders**: search the current workspace, press **Enter** to attach a file or folder tree, or press **Tab** on a folder to continue narrowing inside it. Append `:line` or `:start-end` (for example, `@src/app.ts:42`) to focus a specific line range. Open files from the file viewer appear at the top when the query is empty.
- **@diff**: attach a summary and patches of the workspace’s current Git changes when changes exist.
- **@terminal**: attach recent output from the current chat’s active embedded terminal.

Type **/** at the start of a message (or `、` in an empty box with a Chinese input method) to run quick actions—`/compact`, `/new`, `/terminal`, `/diff`, `/skills`, `/clear`, and `/stop` while a reply is running—or select an enabled skill to insert `$skill-name`. Paths such as `/usr/bin` do not open the command menu.

Attach images, code and text files, PDFs, or folders from the attachment picker, by dragging and dropping into the message box, or by pasting files copied from Finder or File Explorer. Pasting more than 4,000 characters or 60 lines collapses the text into a removable attachment so the draft stays readable; hold **Shift** while pasting to insert long text inline. Attached files and context can be sent with or without additional text, and workspace file chips open directly in the file viewer when clicked.

## Add instructions while Eta is working

Keep typing while a reply or tool is running. The existing stop action becomes send again when you enter a new message. **Enter** or send adds a steering message at the next safe boundary, after the current request and tool round finish. **Cmd+Enter** sends a follow-up that waits until the current work and all steering messages finish. **Shift+Enter** still inserts a newline. Neither mode cancels an active request, tool, or approval wait, but a steering message ends a question the agent is waiting on; steering messages take priority even over earlier follow-ups.

While Eta works through a run of thinking and tool calls, the chat keeps the latest steps on screen and folds earlier ones into a summary row. Once the reply continues, a longer run folds down to that row; click it to see every step. Running work, approval waits, scheduled tasks, screenshots and steps you have opened stay visible.

Your message appears in the conversation immediately using the existing message style, and becomes the same saved message when it takes effect. Stopping cancels current work and pending messages; unexecuted messages are not silently sent again.

## Answer an agent's questions

When the agent needs a decision from you, a card with its questions appears above the message box. Choose an option or type another answer, then submit. **Skip** lets the agent decide for itself, and so does running a task on its automatic schedule, where nobody is there to answer. Unanswered questions from Eta's own agent return when you resume the task after a restart.

Local agents such as Antigravity use the same card. Questions work in local Desktop chats, not in Bot chats, and subagents cannot ask you directly.

A chat can hold up to 32 pending messages, subject to an attachment-size limit. If the queue is full, wait; rejected sends keep your draft. Remote chats require a Bot that supports input queues; older Bots keep the previous running-time restriction. Context compaction and interrupted work still require waiting or explicit recovery.

## Start in a separate worktree

Before sending the first message in a new chat, open the workspace configuration beside the project and enable **New worktree**. Use its branch menu to select an existing branch or enter a new branch name. Eta creates the directory when you send; uncommitted changes in the current checkout stay there. If creation or sending fails, the draft is preserved and retries reuse the created workspace. Checked-out branches and remote-tracking branches become the base of a new local branch. Workspace configuration hides after the chat starts.

See the [sandbox guide](./sandbox.md#在-worktree-中提交) for Git approvals and run-scoped grants. Closing a tab or archiving a chat keeps its worktree.

Desktop stores new worktrees in a separate directory beside its protected data directory. Existing chats keep their execution directories.

## Embedded terminal

Press **Ctrl+\`** (or **Cmd+J** on macOS), select **Toggle terminal** in **Cmd/Ctrl+K**, or open the right sidebar (**Alt+←**) and switch to the **Terminal** tab alongside Files, Code diff, GitHub, and Subagents. Each chat tab keeps its own terminal sessions and stays alive when you switch inspector tabs or close the right sidebar; closing the chat tab or clicking a terminal tab’s **×** ends its process.

New terminals open in the chat’s active project folder, linked worktree, or remote SSH host (reusing an active SSH session when available), and the location menu beside **+** lets you launch shells in any registered project, worktree, home directory, or discovered SSH host. Cloud Bot chats do not run remote terminals yet and offer a local shell instead. Drag the left edge of the right sidebar to resize width. Press **Cmd+F** on macOS (**Ctrl+Shift+F** on Windows/Linux) to search output, **Cmd/Ctrl+Click** to open URLs, and select terminal text to send it straight into the chat composer.

## Review code changes

**Code diff** appears in the right sidebar when the current chat’s execution workspace has Git changes. The file list compares HEAD with the working tree and includes untracked files. Ignored files are excluded. A file can have staged and unstaged changes even when its overall difference is empty. This viewer is read-only. Hover a line in the diff and click or drag **+** to comment on or quote those lines directly into the chat composer.

Choose **View modification** beside a recorded file operation in chat to see that operation’s saved difference, then select a file in the tree to inspect its current state. Saved differences do not change when the file is edited again, committed or deleted. Recording covers Eta’s edit and write tools, including Code mode and subagents. Shell commands and external editors affect the workspace view but do not have an individually attributed history. Older operations may not have a saved difference; unavailable, binary and oversized content is identified rather than reconstructed from today’s files. A non-Git workspace can still show recorded modifications.

Drag the divider at the left edge of the right sidebar to adjust its width; the divider also supports arrow keys. Each sidebar feature remembers its own width across restarts, while keeping space for the main area. The changed-file tree has its own divider and width; resizing the sidebar changes the code area, not the tree.

## Browse GitHub PRs and issues

Open the right sidebar when you want to inspect available content. Select its GitHub tab, then choose PR or Issues in the header to browse open entries. The options menu retains repository selection, state filters, refresh and access status. The GitHub tab appears when the project has a GitHub remote and its host supports GitHub queries; the subagent tab appears when the current chat has subagents. Entries open in your external browser. Repository context follows the chat’s actual execution workspace. **Alt+←** collapses or restores the current sidebar, including from web and settings tabs.

Public repositories support anonymous access. For private repositories or higher rate limits, run gh auth login locally, or on the server for Bot projects, then refresh the GitHub sidebar. This identity is separate from the model’s GitHub Copilot login. Disconnected Bot caches are marked stale; refresh and writes remain unavailable.

## Skills

Skills give an agent reusable instructions. Put each skill in a folder containing `SKILL.md`:

| Scope    | Directory                            |
| -------- | ------------------------------------ |
| Personal | `~/.agents/skills/`                  |
| Project  | `.agents/skills/` inside the project |

Project skills take precedence when names collide. Use **Settings → Skills (设置 → 技能)** to add custom directories, inspect discovery errors, enable or disable skills, and open their folders. Opening a missing skill directory creates it.

Choose a skill from the composer, use **Cmd/Ctrl+Shift+K**, or name it in your request:

```text
$better-readme Refactor this project's README.
```

This example requires an installed skill named `better-readme`; it is not bundled with Eta.

Eta offers the agent skill names and descriptions first. The agent loads full instructions when relevant and reads supporting files only as needed. Activated instructions stay with the conversation across restarts and context compaction. To load an updated version, remove the loaded skill in the composer first, then select it again. Skills use the tools and dependencies already available in your environment; they do not grant extra permissions.

Choose the tool calling mode in **Settings → App → Permissions → Agent mode**. Code mode is the default: the agent combines enabled tools in JavaScript. Standard mode lets the model call tools directly. Both share tool permissions, approvals and the system sandbox. Changes apply to the next new task in any chat; running and recoverable tasks keep their original mode, including their subagents. If Code mode cannot run, switch to Standard mode and start a new task.

## Let the agent use the built-in browser

Ask the main agent to open a page, for example "open localhost:3000 and check that the sign-in form works". It can read the page, click, drag, fill in forms, upload workspace files, take screenshots of the whole page, and check console errors and network requests, which makes it useful for testing web work it has just done. Pages open as background tabs without leaving what you are looking at. Open or close them whenever you like. The agent can open an HTML file from the workspace without starting a server. If your project needs its own development server, start it in Eta's terminal first and tell the agent the address.

You can also ask it to:

- check a page at phone size, in dark mode, or on a slow or offline connection
- see how the page handles an error or empty response, without changing your server
- look for accessibility, mobile and search problems
- find out why a page is slow or keeps using more memory

These settings end with the task. Files the page downloads while the agent works are saved for the agent, not to your Downloads folder, and are removed when Eta closes the chat's session.

While the agent works, macOS shows a movable preview of the page and where the agent clicks. The tab shows "Eta is using this page" next to its address. Select × in the preview or **Stop** in the tab to end browser control for the current task; the page stays open. The agent can use the browser again after you send a new message.

Addresses on your computer and local network open directly. Other sites follow the chat's permission settings: one approval covers that site for the current task, and full access does not ask. The built-in browser keeps you signed in, so remember that the agent may see your account before you approve a site. Content embedded from another site is read only after that site is approved. In read-only mode, clicking, typing, uploading and running scripts also need approval.

The agent can upload files from the workspace, except hidden ones; with full access it can upload any file. It does not use your clipboard. When a site needs a sign-in, complete it in the tab yourself and then ask the agent to continue. This works in local chats only, not in SSH chats or subagents.

## Experimental desktop control

On macOS 14 or later, enable desktop control in **Settings → Permissions → Computer use** to let the main agent read app controls and operate apps in local chats, without restarting Eta. Enabling it also allows image access. For first use, follow the permission links to allow screen recording and accessibility in macOS System Settings, then select a model that accepts images. macOS may require restarting Eta to apply system permissions. Ask the main agent to operate the desktop; both Standard mode and Code mode are supported. The agent reads the selected app’s available controls first and uses screenshots when visual context is needed. No separate target-location model is required. Screenshots show the selected window, including when another app covers it. Input is directed to that window without moving the system cursor; a purple cursor in screenshots marks the agent’s position. A draggable preview appears during computer use and updates with observations and action results; click its × to stop desktop control for this task. A purple pointer and brief click feedback also appear where the target is visible, without moving your system cursor. Stopping the task or revoking permission removes the preview and screen indicators. When the target is on another Space, screenshots may omit menus and child windows; the agent receives a scope notice and uses their accessibility controls. Keep macOS logged in and unlocked while using desktop control. Background input support varies by app, so check the result of important actions. Apps that expose few controls may need more screenshot-based interaction. Stop the task to cancel desktop operations and release its held keys and mouse buttons.

You can also ask the agent to operate menu-bar apps. It selects the app’s status icon and opens its menu or panel, which may appear on your current desktop. Viewing or interacting with the app does not permanently stop the task; the agent observes the changed interface before continuing.

If you are using another window of the same app in the foreground, Eta stops input to avoid redirecting your keyboard focus. Desktop actions can affect other applications and are outside the workspace file sandbox. The agent can never operate Eta’s own windows, so change Eta’s settings yourself. Unless the chat uses full access, terminals, script editors, password managers and System Settings need your approval; one approval covers that app for the current task. Only the main agent of a local Desktop thread can control the computer, including in orchestrator mode; other threads receive a busy result while it holds control.

## Subagents

Subagents let the main agent delegate work to child conversations. Once work is delegated, open the right sidebar with **Alt+←**, then select a task to read its conversation and reported progress. Send a message while it is working to adjust its direction or ask for a summary; messaging a settled or paused task continues the same conversation.

Independent children receive their assigned task and project instructions. Forked children inherit the conversation history at creation.

## Web search and web fetch

Eta includes built-in `web_search` and `web_fetch` tools for looking up current documentation, releases, and web pages across Standard mode, Code mode, and subagents.

In **Auto** routing mode, `web_search` prioritizes configured standalone search providers (**Tavily**, keyed **Exa**, **Brave Search**, or a self-hosted **SearXNG** instance) and direct **DeepSeek** search, then reuses signed-in model credentials (**Codex**, **Google Gemini**, or **OpenAI**), and falls back to built-in keyless **Exa** when nothing is configured. Rate-limited or quota-exhausted providers enter cooldown and fail over automatically. Use **Settings → Tools** to toggle either tool, lock a specific search provider, choose the search model for model-backed providers (such as Codex, Gemini, or OpenAI), save search API keys or a SearXNG URL, and test connectivity.

Use **Settings → Subagents (设置 → 子智能体)** to create presets with instructions, thinking levels, and candidate models. Workers complete their assignments directly by default; enable further delegation for presets that coordinate other agents. The model scope follows the current main model by default; enable other models in the model picker. Nesting depth and concurrency are global settings; the concurrency limit applies separately to each session's agent tree, with extra children queued.

| Mode          | How work is delegated                                                                        |
| ------------- | -------------------------------------------------------------------------------------------- |
| Opportunistic | The main agent delegates when useful.                                                        |
| Orchestrator  | Children execute tools; the main conversation handles discussion, coordination, and results. |

In orchestrator mode, the main conversation remains available between coordinating turns while children keep working. Completion events bring it back to summarize results.

A wait timeout does not stop a child. Stopping cancels work without producing a final answer, but preserves reported progress and history. Stopping the main task stops its entire child tree. To continue unfinished work, explicitly resume it or send a new task after stopping it.

## Scheduled tasks

Open **Scheduled tasks** in the sidebar and create a task with a workspace, prompt and time rule, or choose **Add scheduled task** from an existing chat’s context menu. Plans stay in that chat. Manage them from the task’s sidebar menu: edit, pause, resume, run once or delete. Rules support one-time, intervals of at least five minutes, daily and weekly schedules using your computer’s time zone.

Agents create and manage plans immediately. The tool message shows the result and lets you cancel a plan; all plans remain manageable in the sidebar. Choose the model and permissions in Advanced when creating a task; new task chats default to Full access, and you can select the workspace sandbox instead. Existing chats keep their current permissions unless you change them. When editing a plan, you can save its model and thinking level while tasks are running. The new configuration applies to subsequent model requests; requests already sent keep their original configuration. Tasks use that chat’s model, workspace and approvals and may change files and consume model usage.

Busy chats finish their current work first. Missed recurring slots coalesce into the latest one within a 24-hour window; failed runs do not retry automatically. Archiving pauses plans, and restoring a chat does not resume them. Closing a chat tab keeps schedules active. Pausing a plan stops future triggers. Deleting a plan yourself first stops its chat and child tasks, then removes the plan. Pending management requests retain the effective state until their result is confirmed.

**Run now** queues a run and opens its chat, where its status and any waiting reason appear above the input. If that chat is interrupted, it ends the unfinished turn and starts a new run with the current plan, preserving history and scheduled times. An interrupted chat can block other tasks in the same project: open that chat and resume or stop its unfinished task to free the project.

Local tasks require Eta to be running and the computer awake. macOS keeps running after windows close. Windows exits by default; enable **Keep running after closing windows** in **Settings → App → About → Background** to keep a visible tray with Open and Quit actions. Explicitly quitting stops local scheduling.

Bot schedules stay on the server and continue while Desktop is disconnected or closed. Offline views show stale cached data and disable changes. Older Bots report this feature as unsupported; tasks never move to this computer. Missing workspaces and recovery requirements block execution until resolved.
