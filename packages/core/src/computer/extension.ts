import { defineTool, ROOT_CONVERSATION_ID, section } from "@eta/agent";
import type { Extension, ToolExecutionApi, ToolExecutionResult } from "@eta/agent";
import type { Context } from "@earendil-works/chord/context";
import type { ComputerService, ComputerOwner } from "@eta/computer-use/service";
import { ComputerError } from "@eta/computer-use/protocol";
import type { ComputerInput, ComputerModifier } from "@eta/computer-use/protocol";
import { computerParameters, computerResult } from "./schema.ts";
import { computerImageDigest } from "./images.ts";

// The tool schema validates field types; this table owns per-action field requirements.
const targetHints = ["app", "windowTitle"];
const actions: Record<string, { required: string[]; optional: string[] }> = {
  observe: {
    required: ["app"],
    optional: [
      "windowTitle",
      "screenshot",
      "surface",
      "projection",
      "frameId",
      "rootIndex",
      "windowId",
      "positions",
    ],
  },
  screenshot: { required: [], optional: ["app", "windowTitle", "surface", "windowId"] },
  list: { required: [], optional: ["app"] },
  zoom: { required: ["frameId", "region"], optional: [] },
  release: { required: [], optional: [] },
  wait: {
    required: [],
    optional: [...targetHints, "durationMs", "frameId", "condition", "timeoutMs"],
  },
  open: { required: ["app"], optional: [] },
  click: {
    required: ["frameId"],
    optional: [...targetHints, "point", "elementIndex", "button", "count", "modifiers"],
  },
  hover: { required: ["frameId"], optional: [...targetHints, "point", "elementIndex"] },
  type: {
    required: ["frameId", "text"],
    optional: [...targetHints, "point", "elementIndex", "overwrite", "enter"],
  },
  key: { required: ["frameId", "keys"], optional: [...targetHints, "repeat"] },
  scroll: {
    required: ["frameId"],
    optional: [...targetHints, "point", "elementIndex", "deltaX", "deltaY"],
  },
  drag: { required: ["frameId"], optional: [...targetHints, "point", "to", "path", "durationMs"] },
  set_value: { required: ["frameId", "elementIndex", "text"], optional: targetHints },
  select_text: {
    required: ["frameId", "elementIndex", "text"],
    optional: [...targetHints, "prefix", "suffix", "selectionType"],
  },
  perform_action: { required: ["frameId", "elementIndex", "name"], optional: targetHints },
  set_checked: { required: ["frameId", "elementIndex", "state"], optional: targetHints },
  set_expanded: { required: ["frameId", "elementIndex", "state"], optional: targetHints },
  select: { required: ["frameId", "elementIndex", "name"], optional: targetHints },
};

export function createComputerExtension(options: {
  service: ComputerService;
  owner(api: ToolExecutionApi, context: Context): Promise<ComputerOwner>;
  allowed(): Promise<boolean>;
  /** Applications this call may not select without the user's approval. */
  restricted?(
    app: string | undefined,
    api: ToolExecutionApi,
    context: Context,
  ): Promise<readonly string[]>;
}): Extension {
  const tool = defineTool({
    name: "computer",
    description: [
      "Observe and operate a local app without moving the system cursor or activating it. observe(app) returns a numbered accessibility tree and a frame.id. Input takes that frameId with an elementIndex from its tree, or a point in pixels of its screenshot.",
      "Every input consumes its frame and returns a new one with the resulting state. A control keeps its number while it exists in the window; after an input the tree may be sent as changes only. Unlisted lines are unchanged. An explicit observe returns the full tree.",
      "applied reports delivery (no, yes, unknown) and verification reports the observed effect. Never replay an input whose applied is yes or unknown; read the current state first. targetClosed means the input closed its window; choose the next one from windows.",
      "Finding targets: list shows running apps, list(app) its windows with windowId. surface:'app_menu' lists the app's menu commands; surface:'menu_bar' its status icon. Results name newWindows the app opened.",
      "Visual context: observe(screenshot:true) or screenshot. zoom(frameId,region) reads a small area in detail and keeps the frame.",
      "Large trees: use projection:'overview', expand a boundary with observe({app,frameId,rootIndex,projection}), then 'compact' on the wanted region. Incomplete reads (observation.complete:false, boundaries, unknown) cannot prove absence.",
      "wait({frameId,condition,timeoutMs?}) polls for {kind:'present'|'absent',text,role?,match?:'contains'} or {kind:'enabled'|'value',elementIndex,equals}. Only wait.status 'satisfied' confirms it. wait({durationMs}) is a fixed delay.",
      "Prefer set_value for replacing text, set_checked/set_expanded for a desired state, select for an exact option name in a container, and perform_action for another listed action. type sends keystrokes and can focus, overwrite and press Enter. drag takes point/to or one continuous path.",
      "open(app) launches in the background and returns the app selector to observe. release gives up control.",
    ].join(" "),
    parameters: computerParameters,
    structuredOutputSchema: computerResult,
    replay: "unsafe",
    executionMode: "sequential",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      try {
        const { required, optional } = actions[args.action]!;
        const allowed = [...required, ...optional];
        const unexpected = Object.keys(args).filter(
          (key) => key !== "action" && key !== "description" && !allowed.includes(key),
        );
        if (unexpected.length)
          throw new ComputerError(
            "invalid_input",
            `${args.action} does not accept: ${unexpected.join(", ")}. Allowed fields: ${allowed.join(", ")}.`,
          );
        const missing = required.filter((field) => !Object.hasOwn(args, field));
        if (missing.length)
          throw new ComputerError(
            "invalid_input",
            missing.includes("app")
              ? `${args.action} requires app. Choose the intended application explicitly, e.g. {action:"${args.action}",app:"Google Chrome"${args.action === "observe" ? ",screenshot:true" : ""}}. This call did not select an application or send input.`
              : `${args.action} requires ${missing.join(", ")}. Use the latest result.frame.id; prior completed actions are not undone.`,
          );
        if (
          args.action === "drag" &&
          (args.path ? Boolean(args.point || args.to) : !args.point || !args.to)
        )
          throw new ComputerError(
            "invalid_input",
            "drag requires either path (2–256 points including start/end) or point and to; do not combine them",
          );
        if (
          args.action === "screenshot" &&
          (args.windowTitle || args.surface || args.windowId) &&
          !args.app
        )
          throw new ComputerError(
            "invalid_input",
            "screenshot(windowTitle/windowId/surface) requires app",
          );
        if (
          [args.surface, args.windowTitle, args.windowId].filter((value) => value !== undefined)
            .length > 1
        )
          throw new ComputerError(
            "invalid_input",
            "Use only one of surface, windowTitle and windowId",
          );
        if (
          args.action === "observe" &&
          ((args.frameId !== undefined) !== (args.rootIndex !== undefined) ||
            (args.rootIndex !== undefined && (args.surface || args.windowId !== undefined)))
        )
          throw new ComputerError(
            "invalid_input",
            "Region observe requires frameId and rootIndex together, without surface or windowId",
          );
        if (args.point && args.elementIndex !== undefined)
          throw new ComputerError(
            "invalid_input",
            "Specify either point or elementIndex, not both",
          );
        if (
          ["click", "scroll", "hover"].includes(args.action) &&
          !args.point &&
          args.elementIndex === undefined
        )
          throw new ComputerError("invalid_input", `${args.action} requires point or elementIndex`);
        if (api.conversationId !== ROOT_CONVERSATION_ID) throw new Error("仅主 agent 可以操作桌面");
        if (
          args.action === "wait" &&
          ((args.condition
            ? !args.frameId || args.durationMs !== undefined
            : args.timeoutMs !== undefined) ||
            ((args.app !== undefined || args.windowTitle !== undefined) && !args.frameId))
        )
          throw new ComputerError(
            "invalid_input",
            "Use {action:'wait',frameId,condition,timeoutMs?} for a condition, or {action:'wait',durationMs,frameId?} for a fixed delay; do not combine condition and durationMs. app/windowTitle hints require frameId and only validate its existing target.",
          );
        const owner = await options.owner(api, context);
        if (args.action === "release") {
          await options.service.release(owner);
          return {
            structuredOutput: { ok: true, notes: ["Desktop control released."] },
            output: [{ type: "text", text: "Desktop control released." }],
          };
        }
        if (!(await options.allowed())) throw new Error("桌面控制未开启，或图片已被禁止");
        const agent = await api.agent(context);
        const model = agent.model && api.models.getModel(agent.model.provider, agent.model.modelId);
        if (!model?.input.includes("image")) throw new Error("当前模型不支持图片，不能操作桌面");
        const limits = model.inputLimits?.images?.resize;
        if (model.inputLimits?.images?.maxPerMessage === 0) throw new Error("当前模型不允许图片");
        const signal = AbortSignal.any([
          ...(context.abortSignal ? [context.abortSignal] : []),
          AbortSignal.timeout(30000),
        ]);
        const restrictedApps = (await options.restricted?.(args.app, api, context)) ?? [];
        const access = restrictedApps.length ? { restrictedApps } : {};
        if (args.action === "list") {
          const { hint, ...listing } = {
            hint: undefined,
            ...(await options.service.list(
              owner,
              signal,
              args.app === undefined ? undefined : { app: args.app, ...access },
            )),
          };
          const notes = [
            ...(hint ? [hint] : []),
            "Select one with observe(app), adding windowId for a specific window. The current frame is unchanged.",
          ];
          return {
            structuredOutput: { ok: true, ...listing, notes },
            output: [{ type: "text", text: JSON.stringify({ ...listing, notes }) }],
          };
        }
        if (args.action === "zoom") {
          const { image, ...detail } = await options.service.zoom(
            owner,
            args.frameId!,
            args.region!,
            signal,
            limits,
          );
          const metadata = {
            ...detail,
            notes: [
              "This image is only for reading. frame is unchanged; point still uses the original screenshot's pixels.",
            ],
          };
          return {
            details: { computerImages: [computerImageDigest(image)] },
            structuredOutput: { ok: true, ...metadata, image: { ...image } },
            output: [{ type: "text", text: JSON.stringify(metadata) }, image],
          };
        }
        if (args.action === "open") {
          const application = await options.service.open(
            owner,
            args.app!,
            signal,
            access.restrictedApps,
          );
          const notes = [
            application
              ? "Application launched in the background. Use observe with the returned app selector (not the launch name) before input; launch completion does not prove a window is ready."
              : "Application launch requested. Use observe(app) before input; launch completion does not prove the UI is ready.",
          ];
          return {
            structuredOutput: { ok: true, ...application, notes },
            output: [{ type: "text", text: JSON.stringify({ ...application, notes }) }],
          };
        }
        let result;
        if (args.action === "observe")
          result = await options.service.observe(
            owner,
            {
              app: args.app!,
              ...(args.windowTitle === undefined ? {} : { windowTitle: args.windowTitle }),
              ...(args.surface === undefined ? {} : { surface: args.surface }),
              ...(args.projection === undefined ? {} : { projection: args.projection }),
              ...(args.frameId === undefined ? {} : { frameId: args.frameId }),
              ...(args.rootIndex === undefined ? {} : { rootIndex: args.rootIndex }),
              ...(args.windowId === undefined ? {} : { windowId: args.windowId }),
              ...(args.positions === undefined ? {} : { positions: args.positions }),
              ...access,
            },
            signal,
            limits,
            args.screenshot,
          );
        else if (args.action === "screenshot")
          result = await options.service.screenshot(
            owner,
            signal,
            limits,
            args.app
              ? {
                  app: args.app,
                  ...(args.windowTitle === undefined ? {} : { windowTitle: args.windowTitle }),
                  ...(args.surface === undefined ? {} : { surface: args.surface }),
                  ...(args.windowId === undefined ? {} : { windowId: args.windowId }),
                  ...access,
                }
              : undefined,
          );
        else if (args.action === "wait")
          result = args.condition
            ? await options.service.waitUntil(
                owner,
                args.frameId!,
                args.condition,
                args.timeoutMs ?? 5000,
                signal,
                { app: args.app, windowTitle: args.windowTitle },
              )
            : await options.service.wait(owner, args.durationMs ?? 500, signal, limits, {
                frameId: args.frameId,
                app: args.app,
                windowTitle: args.windowTitle,
              });
        else {
          const element =
            args.elementIndex === undefined ? {} : { elementIndex: args.elementIndex };
          const point = args.point ? { point: args.point } : {};
          let input: Exclude<ComputerInput, { action: "open" }>;
          switch (args.action) {
            case "click":
              input = {
                action: "click",
                ...point,
                ...element,
                button: args.button ?? "left",
                count: args.count ?? 1,
                // The service validates and normalizes aliases before delivery.
                ...(args.modifiers?.length
                  ? { modifiers: args.modifiers as ComputerModifier[] }
                  : {}),
              };
              break;
            case "hover":
              input = { action: "hover", ...point, ...element };
              break;
            case "type":
              input = {
                action: "type",
                text: args.text!,
                ...point,
                ...element,
                overwrite: args.overwrite,
                enter: args.enter,
              };
              break;
            case "key":
              input = {
                action: "key",
                keys: args.keys!,
                ...(args.repeat === undefined ? {} : { repeat: args.repeat }),
              };
              break;
            case "scroll":
              input = {
                action: "scroll",
                ...point,
                ...element,
                deltaX: args.deltaX ?? 0,
                deltaY: args.deltaY ?? 0,
              };
              break;
            case "drag":
              input = {
                action: "drag",
                from: args.path?.[0] ?? args.point!,
                to: args.path?.at(-1) ?? args.to!,
                ...(args.path ? { path: args.path } : {}),
                ...(args.durationMs === undefined ? {} : { durationMs: args.durationMs }),
              };
              break;
            case "set_value":
              input = { action: "set_value", elementIndex: args.elementIndex!, text: args.text! };
              break;
            case "select_text":
              input = {
                action: "select_text",
                elementIndex: args.elementIndex!,
                text: args.text!,
                prefix: args.prefix,
                suffix: args.suffix,
                selectionType: args.selectionType,
              };
              break;
            case "perform_action":
            case "select":
              input = {
                action: args.action,
                elementIndex: args.elementIndex!,
                name: args.name!,
              };
              break;
            case "set_checked":
            case "set_expanded":
              input = { action: args.action, elementIndex: args.elementIndex!, state: args.state! };
              break;
            default:
              throw new ComputerError("invalid_input", "未知桌面动作");
          }
          result = await options.service.input(owner, args.frameId!, input, signal, limits, {
            app: args.app,
            windowTitle: args.windowTitle,
          });
        }
        if ("targetClosed" in result) {
          const { targetClosed, app, windows, applied, verification } = result;
          const metadata = {
            targetClosed,
            app,
            windows,
            notes: [
              windows.length
                ? "The input closed its window. Observe one of these windows with windowId before further input."
                : "The input closed its window and none remains. Observe or open an app before further input.",
            ],
            applied,
            verification,
          };
          return {
            structuredOutput: { ok: true, ...metadata },
            output: [{ type: "text", text: JSON.stringify(metadata) }],
          };
        }
        const notes = [
          ...(result.frame
            ? [
                "Element indexes belong to this frame only. Read the returned state before deciding the next target.",
              ]
            : ["No actionable frame was returned. Observe the intended target before input."]),
          ...(result.frame?.excludesChildWindows
            ? [
                "The target is on another Space. This image excludes menus and child windows; use their numbered accessibility controls. Their absence from this image does not mean they are closed.",
              ]
            : []),
          ...("image" in result && result.image
            ? [
                "Coordinates are pixels in the returned target-window image. The drawn agent cursor is independent of the system cursor.",
              ]
            : [
                "No screenshot is included in this result. Use observe(screenshot:true) or screenshot when visual context is needed.",
              ]),
        ];
        const image = "image" in result ? result.image : undefined;
        const metadata = {
          ...(result.frame ? { frame: result.frame } : {}),
          ...("wait" in result ? { wait: result.wait } : {}),
          ...("newWindows" in result && result.newWindows ? { newWindows: result.newWindows } : {}),
          ...("accessibility" in result
            ? {
                accessibility: result.accessibility,
                app: result.app,
                windowTitle: result.windowTitle,
                ...("observation" in result ? { observation: result.observation } : {}),
              }
            : {}),
          notes,
          ...("applied" in result && result.applied
            ? { applied: result.applied, verification: result.verification }
            : {}),
        };
        const update = "accessibilityUpdate" in result ? result.accessibilityUpdate : undefined;
        const details = {
          ...(image ? { computerImages: [computerImageDigest(image)] } : {}),
          ...("accessibility" in result
            ? { computerTree: update ? ("update" as const) : ("full" as const) }
            : {}),
        };
        return {
          ...(Object.keys(details).length ? { details } : {}),
          // A script may never print an earlier frame, so it always receives the full tree too.
          structuredOutput: {
            ok: true,
            ...metadata,
            ...(update ? { accessibilityUpdate: update } : {}),
            ...(image ? { image: { ...image } } : {}),
          },
          // In Standard mode the model has read every previous result; changes are enough.
          output: [
            {
              type: "text",
              text: JSON.stringify(update ? { ...metadata, accessibility: update.text } : metadata),
            },
            ...(image ? [image] : []),
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = error instanceof ComputerError ? error.code : "unavailable";
        const applied = error instanceof ComputerError ? error.applied : "no";
        const recovery =
          code === "user_interrupted"
            ? "The user explicitly stopped desktop control. Stop computer-use for this task and wait for a new user instruction. Do not retry, re-observe, reopen, or release-and-reacquire control."
            : code === "invalid_input" && applied === "no"
              ? "This call was not applied. Correct its parameters and continue the task; no new user instruction is needed for parameter recovery. Do not replay earlier successful actions."
              : code === "approval_required"
                ? "Repeat this call with the exact bundle identifier in app to ask the user for approval. If it is refused, continue without this application."
                : code === "target_denied"
                  ? "This application cannot be operated. Do not look for another way to control it; ask the user to make the change."
                  : code === "session_unavailable"
                    ? "The Mac is locked or its session is unavailable. Ask the user to unlock it before continuing."
                    : (code === "target_not_found" || code === "ambiguous_target") &&
                        applied === "no"
                      ? "Use list or list(app) to choose an exact app and windowId. This call was not applied."
                      : code === "target_closed" && applied === "no"
                        ? "The observed window or app closed. Use list(app), then observe a remaining window."
                        : code === "unsupported_action" && applied === "no"
                          ? "This call was not applied and this control does not support it. Observe again and use one of its listed actions, or a screenshot point."
                          : code === "stale_frame" || applied !== "no"
                            ? "The interface or input target changed. Observe the target again and continue from its current state. Do not blindly replay an input with applied=yes or unknown."
                            : undefined;
        const failure = {
          ok: false,
          error: { code, message },
          applied,
          verification: (error instanceof ComputerError ? error.verification : undefined) ?? {
            status: applied === "no" ? "unverified" : "unknown",
          },
          ...(recovery ? { recovery } : {}),
        };
        return {
          isError: true,
          structuredOutput: failure,
          output: [{ type: "text", text: JSON.stringify(failure) }],
        };
      }
    },
  });
  return {
    name: "computer",
    tools: [tool],
    sections: [
      section("computer-use", async ({ conversationId }) =>
        conversationId === ROOT_CONVERSATION_ID && (await options.allowed())
          ? [
              "The computer tool is available for local desktop UI, including existing browser windows; it needs no browser connector or skill.",
              "Start with computer({action:'observe',app:'APP'}). Inspect each returned state before choosing the next target, and chain only already-decided steps. When the state proves the task is complete, report the result; take a screenshot only when visual evidence is needed.",
              "Quiet pixels do not prove that loading or sending finished. Use a wait condition for asynchronous changes.",
              "Some apps need the user's approval before they are operated; the request is shown to the user automatically. Eta's own windows can never be operated: ask the user to change its settings.",
              "In Code mode, tools.computer is already callable without discovery. First call: const r=await tools.computer({action:'observe',app:'APP'}); if(!r.ok){text(r);return;} store('frame',r.frame?.id); text({frame:r.frame,accessibility:r.accessibility,observation:r.observation,applied:r.applied,verification:r.verification,targetClosed:r.targetClosed,windows:r.windows,newWindows:r.newWindows,notes:r.notes}); if(r.image)image(r.image); Never print image base64. accessibility is always the full tree; print accessibilityUpdate.text instead only when you already printed the frame named by accessibilityUpdate.since. End the script to read a result before choosing an unknown target. Correct parameter errors in the next script and continue; stop only when told the user stopped control.",
            ].join("\n")
          : undefined,
      ),
    ],
  };
}
