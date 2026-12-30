import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AgentDoc, GenerationTask, LiveDoc, ROOT_CONVERSATION_ID, hook } from "@eta/agent";
import type {
  Harness,
  Registry,
  Conversation,
  Extension,
  Storage,
  ToolRegistration,
} from "@eta/agent";
import { createToolSearchTool } from "@eta/agent/tool-search";
import { omitImages, omitUnsupportedMedia } from "../../images/content.ts";
import { supportsNativeMedia } from "../../images/types.ts";
import type { RuntimeSettings } from "../../shared/runtime-settings.ts";
import type { SkillCatalog } from "../../skills/types.ts";
import type { createSubagentsExtension } from "../../agent/extension/subagent/index.ts";
import type { CoreEnvironment } from "../environment.ts";
import { createSkillsExtension, SkillsDoc } from "../skills/extension.ts";
import { InputsDoc, RecoveryDoc } from "../runs/inputs.ts";
import { boundComputerImages, boundComputerTrees } from "../../computer/images.ts";

/**
 * Wrap `@eta/agent/tool-search` so Standard Mode never discovers or lifts `codemode`
 * out of `modelTools.remove`, while still discovering deferred plugin/host tools on demand.
 */
function createRuntimeToolSearchTool() {
  const base = createToolSearchTool();
  return {
    ...base,
    execute: (
      input: Parameters<typeof base.execute>[0],
      api: Parameters<typeof base.execute>[1],
      context: Parameters<typeof base.execute>[2],
    ) =>
      base.execute(
        input,
        Object.create(api, {
          agent: {
            value: async (ctx: Parameters<typeof api.agent>[0]) => {
              const agent = await api.agent(ctx);
              return {
                ...agent,
                deferred: agent.deferred.filter((tool) => tool.name !== "codemode"),
              };
            },
          },
        }),
        context,
      ),
  };
}

export function createRuntimeTools({
  registry,
  storage,
  harness,
  subagents,
  schedule,
  direct,
  readSettings,
  skillCatalog,
  plugins,
}: {
  registry: Registry;
  storage: Storage;
  harness: () => Harness | undefined;
  subagents: ReturnType<typeof createSubagentsExtension>;
  schedule: ReturnType<typeof import("../schedules/extension.ts").createScheduleExtension>["tool"];
  /** Tools an orchestrator keeps besides delegation. */
  direct: readonly ToolRegistration[];
  readSettings: () => Promise<RuntimeSettings>;
  skillCatalog: () => Promise<SkillCatalog>;
  plugins?: CoreEnvironment["plugins"];
}) {
  const codingTools = registry.snapshot().extension("coding-tools")!;
  const webTools = registry.snapshot().extension("web-tools");
  const codemode = registry.snapshot().extension("codemode")!.tools![0]!;
  const toolSearch = createRuntimeToolSearchTool();
  let computer: Extension | undefined;
  const installedPlugins = new Set<string>();
  let skills = createSkillsExtension(
    { directories: [], skills: [], issues: [] },
    { defaultThinkingLevel: "off" },
  );
  const refreshTools = async () => {
    const settings = await readSettings();
    computer ??= registry.snapshot().extension("computer");
    if (computer)
      registry.install({
        ...computer,
        tools: settings.computerUse && !settings.blockImages ? computer.tools : [],
      });
    const subagentsEnabled = settings.subagents?.enabled !== false;
    // Keep task definitions installed so existing delegates can finish or be stopped while disabled.
    registry.install({
      ...subagents.extension,
      tools: subagentsEnabled ? [subagents.tool, subagents.updateTool] : [subagents.updateTool],
    });
    const disabled = new Set<string>(settings.disabledTools ?? []);
    registry.install({
      ...codingTools,
      tools: codingTools.tools?.filter((tool) => !disabled.has(tool.name)),
    });
    if (webTools) {
      registry.install({
        ...webTools,
        tools: webTools.tools?.filter((tool) => !disabled.has(tool.name)),
      });
    }
    const state =
      harness() && (await harness()!.snapshot(SkillsDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT));
    skills = createSkillsExtension(
      await skillCatalog(),
      settings,
      Boolean(state?.active.length),
      async (conversationId) => {
        if (conversationId !== ROOT_CONVERSATION_ID) return;
        const active = await harness()!.snapshot(LiveDoc, conversationId, BACKGROUND_CONTEXT);
        const root = await harness()!.conversation(conversationId, BACKGROUND_CONTEXT);
        if (!root) return;
        const records =
          (await harness()!.snapshot(InputsDoc, conversationId, BACKGROUND_CONTEXT))?.records ?? [];
        const activeInputs = new Set((active?.run?.inputs ?? []).map(Number));
        for (const record of records) {
          if (record.skillsPrepared && !record.recoverable) continue;
          const id =
            record.id ??
            (
              await storage.submissionByRequest(
                conversationId,
                record.requestId,
                BACKGROUND_CONTEXT,
              )
            )?.id;
          if (id === undefined || !activeInputs.has(id)) continue;
          if (!record.skillsPrepared) {
            const recovery = await harness()!.snapshot(
              RecoveryDoc,
              conversationId,
              record.requestId,
              BACKGROUND_CONTEXT,
            );
            await skills.activateExplicit(
              root,
              recovery?.prompt ?? record.prompt ?? "",
              harness()!,
            );
          }
          await root.commit(async (tx) => {
            const doc = await tx.doc(InputsDoc, conversationId);
            const current = doc.records.find((current) => current.requestId === record.requestId);
            if (current) {
              current.skillsPrepared = true;
              delete current.prompt;
              current.recoverable = false;
              await tx.retireDoc(RecoveryDoc, conversationId, record.requestId);
            }
          }, BACKGROUND_CONTEXT);
        }
      },
    );
    registry.install(skills.extension);
    const activePlugins = plugins ? await plugins.extensions() : [];
    const activePluginNames = new Set(activePlugins.map((ext) => ext.name));
    for (const previousName of installedPlugins) {
      if (!activePluginNames.has(previousName)) {
        registry.install({ name: previousName, tools: [], sections: [] });
        installedPlugins.delete(previousName);
      }
    }
    for (const pluginExtension of activePlugins) {
      registry.install(pluginExtension);
      installedPlugins.add(pluginExtension.name);
    }
    const effectiveTools = new Map<string, ToolRegistration>();
    for (const { tool } of registry.snapshot().tools()) effectiveTools.set(tool.name, tool);
    const hasDiscoverableDeferred = [...effectiveTools.values()].some(
      (tool) =>
        tool.deferred === true &&
        tool.name !== "codemode" &&
        (tool.callers === undefined || tool.callers.includes("model")),
    );
    registry.install({
      name: "tool-search",
      tools: hasDiscoverableDeferred ? [toolSearch] : [],
    });
    const pluginTools = activePlugins.flatMap((ext) => ext.tools ?? []);
    if (harness()) {
      const root = await harness()!.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT);
      await root?.configure(
        {
          tools:
            subagentsEnabled && settings.subagents?.mode === "orchestrator"
              ? [
                  codemode,
                  ...(hasDiscoverableDeferred ? [toolSearch] : []),
                  subagents.tool,
                  schedule,
                  ...direct,
                  ...(registry.snapshot().extension("computer")?.tools ?? []),
                  ...(registry.snapshot().extension("browser")?.tools ?? []),
                  ...(registry.snapshot().extension("compute")?.tools ?? []),
                  ...pluginTools,
                ]
              : { remove: [subagents.updateTool] },
        },
        BACKGROUND_CONTEXT,
      );
    }
  };
  registry.install({
    name: "desktop-image-settings",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async ({ messages }, api, context) => {
          if ((await readSettings()).blockImages) return { messages: omitImages(messages) };
          const agent = await api.snapshot(AgentDoc, api.conversationId, context);
          const mediaSafe = supportsNativeMedia(agent?.model?.provider)
            ? messages
            : omitUnsupportedMedia(messages);
          return { messages: boundComputerImages(boundComputerTrees(mediaSafe)) };
        },
      }),
    ],
  });
  return {
    refresh: refreshTools,
    prepareSkills: (conversation: Conversation, prompt: string) =>
      skills.activateExplicit(conversation, prompt, harness()!),
  };
}
