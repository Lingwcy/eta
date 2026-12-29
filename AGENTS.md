# Eta

Eta is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## A small glossary

We need to be on the same page with terminology. When communicating, use this language:

- **you** means the agent reading this file and changing Eta
- **we, us, and maintainers** mean Theo, Julius and the people building Eta. These are who you are talking to now.
- **user** means the person using Eta to direct coding agents.
- **agent** means the coding agent a user runs inside Eta. Depending on context, that may also include you.
- **provider** means the agent runtime or harness Eta talks to, such as Codex, Claude, Cursor, or OpenCode.
- **client** means Eta's Electron desktop UI, including its renderer.
- **project** means an environment-local workspace record rooted at a directory.
- **thread** means the durable conversation and work history for a project.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Entry points.** A behavior reachable from the chat view is usually also reachable from Settings, the command palette, and a keybinding. Fixing one is not fixing the feature.
- **Clients.** Desktop (Electron main process, preload bridge and React renderer)
- **Reverse states.** If you added a way in, add the way out and the way to see it. Snooze needs unsnooze. Close needs reopen. A one-way door is a bug.
- **Docs.** Check whether the change makes existing guidance inaccurate. Apply the [documentation rules](#documentation) before adding anything.

## Lessons

Before changing code, read [LESSONS.md](LESSONS.md) for rules learned from
previous fixes and the commits that support them. Apply the relevant lessons
when implementing and reviewing a change.

When a fix or review reveals a recurring mistake, update the existing lesson
or add one with concrete evidence. Follow the review and promotion process in
that file. Lessons observed on three separate review dates become lasting
rules in the relevant section of this file; retain their evidence in LESSONS.md.

## Verifying

- Smallest proof that the change works. `vp test run <files>` for the tests you touched, targeted lint and typecheck for the scope you changed.
- Test meaningful logic or observable behavior. Do not render components to static markup to assert props or attributes, or add tests that merely assert callback wiring or mirror the implementation.
- **Do not run repo-wide checks.** No `vp check`, no `vp run -r test`, no `vp run -r typecheck` unless I ask. CI owns the full suite.
- Selective test runs resolve workspace packages through their built output in `packages/*/dist`, not their sources. Rebuild a dependency whose source moved (`vp run @eta/core#build`) before trusting a failure: on 2026-10-20 a `packages/core/dist` that predated #306 made four merged read-route tests return 500 and `POST /v1/threads/:id/stop` throw `this.core.threadMetadata is not a function` until the package was rebuilt.
- For Mobile SDK changes, run `vp exec expo install --check` in `apps/mobile` against live recommendations as well as a frozen install, then export both platforms. Keep release-age exceptions limited to required exact versions and verify unrelated workspace importers stay unchanged.
- Backend behavior changes ship with focused tests for that behavior.
- Streaming parsers must preserve frames across arbitrary byte boundaries without repeatedly scanning accumulated prefixes or retaining unbounded per-read metadata. Exercise fragmented input, size limits, cancellation and constrained-heap controls; protocol fixtures are not native-client acceptance.
- Check producer exit statuses before treating command output as a successful observation. Pipelines can hide upstream failures; distinguish expected empty/truncated results from errors, preserve failure diagnostics, and retain cancellation and cleanup. A successful final pipeline stage does not prove the read succeeded.
- Validate persisted values and identity keys against the serialized read contract before committing writes. Check encoding/normalization and non-finite values, use actual persistence/reopen controls, and preserve existing durable state when rejecting an update.
- Treat external IDs as own data keys on both reads and writes. Distinguish missing entries from inherited properties, avoid prototype setters when building dictionaries, and cover persistence/reopen with keys such as `constructor` and `__proto__` rather than banning valid IDs.
- User deletion must stop a conversation and its child work before removing it or its scheduled plan. Explicit manual execution of an interrupted schedule starts a fresh turn. Validate request identity and revision before cancellation, retain ownership through cancellation, and resolve uncertain admissions before restarting.
- GUI tools accept unambiguous user-facing aliases and validate optional target hints against the admitted frame without retargeting it. Reject ambiguous matches, and report whether input was applied before suggesting a retry.
- Carry the original operation ownership across awaits. Before committing state or starting nested work, validate the actual admission/client/view identity, not just a stable ID or an unrelated epoch. Bind in-flight coalescing and cleanup to that owner so a stale completion cannot overwrite or release its replacement. Dispose newly returned resources if their owning runtime or policy scope retired while allocation was pending.
- When adding a runtime dependency, verify its published exports and packaged dependency graph through the actual entry points, including DOM integration tests that transform host services. Development builds and typechecks can hide missing exports or reliance on prebuilt workspace output.
- Wait for observable readiness or completion with bounded, phase-appropriate deadlines that allow native startup. Use controlled fixture gates rather than fixed sleeps, release held work in `finally` even when startup assertions fail, and do not treat a timeout increase or a successful retry alone as proof of a fix.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. End with the model and harness that did the work.
- UI changes need before/after images. Motion or timing needs a short video.
- Upload PR evidence to GitHub. Never commit PR-only screenshots or assets such as `.github/pr-assets/`.
- One concern per PR. If the description says "also", split it.
- When babysitting: poll checks and comments newer than the last push, verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new. Stop when the bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields or methods, narrate control flow, maintain file catalogs, or append PR summaries. Types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- Keep a local implementation explanation in a nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks. Give each major feature a concise section explaining what it does, how to start, and anything unintuitive. A settings path is useful; descriptions of visible buttons, icons, layouts, animations, or every UI state are not. Before adding text, ask what task or decision it helps the user with.
- Keep user docs in the shipped product's voice, without implementation details or contributor tooling. Update the relevant feature section when how to use it changes. A UI tweak does not need a documentation entry, and a new control does not need its own page.

## Where code lives

- `apps/desktop` - Electron main process, preload bridge and React/Vite renderer. Read `.repos/effect-smol/LLMS.md` before writing Effect code.
- `packages/agent` - agent runtime and session model.

- `.repos/` - vendored read-only references. Prefer their patterns over invented ones. Never edit or import from them. Sync with `vpr sync:repos` when bumping the matching dependency.

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- `apps/desktop/renderer/src/components/ui` exports own their look. Pick a `variant` or `size`; do not restyle one with `className`. If none fits and the look is a generic concept, add a variant to the component; a look that belongs to one feature stays in that feature's own component, not in `components/ui`. Layout classes (width, flex, margin, position) belong on the parent. `shadcn/no-restyle` fails lint on violations.
- Inferred types over annotations. `any` is the enemy.
- Comments describe how a thing is used, and move when the code moves. To be used mostly to describe functions, not to annotate every line of behavior.
- Our users drive agents all day and notice a dropped frame, a lying spinner, and a stale label. Keep resting UI idle and avoid heavy continuous repaints on high-refresh displays; continuous breathing or spinner animations are allowed for active loading states and running indicators (such as sidebar thread/project activity and tab running dots) as long as they animate only compositor-friendly properties (`transform`, `opacity`), pause or unmount when hidden/collapsed or inactive, and respect `prefers-reduced-motion`.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
- Do not make unauthorized additions to finalized UI components. If required by business needs, please consult the team before proceeding—especially for complex components such as input fields and utility function calls.

## UI

- Follow the maintainer's supplied UI reference and existing component style across every state, including nested menus, naming, empty, loading and error states. Completing an interaction does not authorize a different visual style.
- Compact utility popovers use the thread context menu as their reference: 12px text, roughly 26–28px rows, small icons, restrained padding and content-sized width. Inline naming stays a single compact menu row with a borderless input and a small confirmation action; do not expand it into a wide form, large outlined field, card or dialog.
- Use shared `variant` and `size` props for this appearance. Keep explanatory paragraphs and extra actions out of compact menus unless the maintainer explicitly requests them or they are necessary to resolve an actionable error.
- Preserve approved visibility and entry points. The composer context bar and worktree configuration belong to an unsent chat and hide after the chat starts. Do not add a persistent thread bar, workspace management dialog, Environment configuration item or project/workspace settings page without explicit approval.
- Exercise the real popup interactions after changes; typecheck and builds alone cannot detect missing compound-component contexts. Browser or computer-use verification still requires the maintainer's explicit agreement.

## Additional tips

- Don't verify with browsers or computer use unless the user explicitly agrees or requests it.
- Security is important, but should not be over-indexed on, especially for dev mode/maintainer-only features.

## Release

read file path: docs/release.md
