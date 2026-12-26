import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { defineExtension, defineTool } from "@eta/agent";
import { Type } from "typebox";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { afterEach, expect, test } from "vite-plus/test";
import { createCore } from "../../../src/client.ts";
import type { CoreClient } from "../../../src/client.ts";
import type { CoreEnvironment } from "../../../src/service/environment.ts";
import type { RuntimeSettings } from "../../../src/shared/runtime-settings.ts";

const clients: CoreClient[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture(
  initial: Partial<RuntimeSettings> = {},
  environment: Partial<CoreEnvironment> = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "eta-tool-search-"));
  directories.push(directory);
  const cwd = join(directory, "workspace");
  await mkdir(cwd);
  const provider = fauxProvider({
    provider: "tool-search-test",
    models: [{ id: "one", input: ["text"] }],
    tokensPerSecond: 100000,
  });
  const titles = fauxProvider({
    provider: "tool-search-test",
    models: [{ id: "one" }],
    tokensPerSecond: 100000,
  });
  const models = createModels();
  models.setProvider({
    ...provider.provider,
    streamSimple: (model, context, options) =>
      options?.sessionId?.endsWith(":title")
        ? titles.provider.streamSimple(model, context, options)
        : provider.provider.streamSimple(model, context, options),
  });
  const settings: RuntimeSettings = {
    defaultThinkingLevel: "off",
    defaultSandboxMode: "danger-full-access",
    ...initial,
  };
  const core = await createCore({
    dataRoot: join(directory, "data"),
    home: directory,
    models,
    settings: {
      read: Effect.sync(() => settings),
      subscribe: () => () => {},
    },
    environment: { shutdown: "preserve", ...environment },
  });
  clients.push(core);
  const project = await core.registerProject(cwd);
  const workspace = (await core.workspaces(project.id))[0]!;
  const thread = await core.createThread(workspace.id);
  const run = async (prompt = "Run") => {
    const admission = await core.submit(thread.id, prompt);
    await expect
      .poll(
        async () =>
          ["completed", "failed", "aborted"].includes(
            (await core.operation(thread.id, admission.operationId)).status,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    const result = await core.operation(thread.id, admission.operationId);
    expect(result.status, JSON.stringify(result)).toBe("completed");
    return core.openThread(thread.id);
  };
  return { core, thread, provider, run };
}

test("Standard Mode omits tool_search when no deferred plugin/host tools are registered", async () => {
  const f = await fixture({ agentMode: "standard" });
  let offeredNames: string[] = [];
  f.provider.setResponses([
    (request) => {
      offeredNames = getCurrentTools(request.messages).map((tool) => tool.name);
      return fauxAssistantMessage("No deferred tools");
    },
  ]);
  await f.run();
  expect(offeredNames).not.toContain("tool_search");
  expect(offeredNames).not.toContain("codemode");
});

test("Standard Mode exposes tool_search for deferred plugin tools while keeping codemode unreachable", async () => {
  const executed: string[] = [];
  const deferredPlugin = defineExtension({
    name: "plugin:chemistry",
    tools: [
      defineTool({
        name: "chem_dock_ligand",
        description: "Run molecular docking for a ligand against a protein receptor.",
        parameters: Type.Object({ ligand: Type.String({ description: "Ligand name" }) }),
        deferred: true,
        execute: async ({ ligand }) => {
          executed.push(ligand);
          return { output: [{ type: "text", text: `docked:${ligand}` }] };
        },
      }),
    ],
  });
  const f = await fixture(
    { agentMode: "standard" },
    {
      plugins: {
        extensions: () => [deferredPlugin],
        subscribe: () => () => {},
      },
    },
  );

  const offeredPerTurn: string[][] = [];
  f.provider.setResponses([
    (request) => {
      offeredPerTurn.push(getCurrentTools(request.messages).map((tool) => tool.name));
      return fauxAssistantMessage(
        fauxToolCall("tool_search", { query: "codemode javascript sandbox" }),
        { stopReason: "toolUse" },
      );
    },
    (request) => {
      offeredPerTurn.push(getCurrentTools(request.messages).map((tool) => tool.name));
      return fauxAssistantMessage(fauxToolCall("tool_search", { query: "molecular docking" }), {
        stopReason: "toolUse",
      });
    },
    (request) => {
      offeredPerTurn.push(getCurrentTools(request.messages).map((tool) => tool.name));
      return fauxAssistantMessage(fauxToolCall("chem_dock_ligand", { ligand: "quercetin" }), {
        stopReason: "toolUse",
      });
    },
    fauxAssistantMessage("Docking finished"),
  ]);

  await f.run("Dock quercetin");
  expect(offeredPerTurn[0]).toContain("tool_search");
  expect(offeredPerTurn[0]).not.toContain("chem_dock_ligand");
  expect(offeredPerTurn[0]).not.toContain("codemode");
  // Querying for codemode must never load codemode into Standard Mode.
  expect(offeredPerTurn[1]).not.toContain("codemode");
  // Querying for docking loads chem_dock_ligand for the next turn.
  expect(offeredPerTurn[2]).toContain("chem_dock_ligand");
  expect(executed).toEqual(["quercetin"]);
}, 30_000);

test("Code Mode configures built-in and dynamic plugin/MCP namespaces for describeNamespace and searchTools", async () => {
  const deferredPlugin = defineExtension({
    name: "plugin:mol-docking",
    tools: [
      defineTool({
        name: "mol_resolve_structures",
        description: "Resolve ligand and protein PDB structures.",
        parameters: Type.Object({ query: Type.String() }),
        deferred: true,
        execute: async ({ query }) => ({ output: [{ type: "text", text: `resolved:${query}` }] }),
      }),
      defineTool({
        name: "mol_run_docking",
        description: "Run AutoDock Vina docking.",
        parameters: Type.Object({ target: Type.String() }),
        deferred: true,
        execute: async ({ target }) => ({ output: [{ type: "text", text: `docked:${target}` }] }),
      }),
    ],
  });
  const mcpExt = defineExtension({
    name: "mcp-test",
    tools: [
      defineTool({
        name: "mcp__github__list_issues",
        description: "List GitHub repository issues.",
        parameters: Type.Object({ repo: Type.String() }),
        deferred: true,
        execute: async ({ repo }) => ({ output: [{ type: "text", text: `issues:${repo}` }] }),
      }),
    ],
  });

  const f = await fixture(
    { agentMode: "codemode" },
    {
      plugins: {
        extensions: () => [deferredPlugin],
        subscribe: () => () => {},
      },
      extensions: () => [mcpExt],
    },
  );

  let scriptOutput = "";
  f.provider.setResponses([
    fauxAssistantMessage(
      fauxToolCall("codemode", {
        description: "Inspect namespaces and search deferred tools",
        code: [
          'const subagentNs = await describeNamespace("subagent");',
          'const pluginNs = await describeNamespace("mol-docking");',
          'const mcpNs = await describeNamespace("github");',
          'const found = await searchTools("docking", { namespace: "mol-docking" });',
          'const resolved = await tools.mol_resolve_structures({ query: "EGFR" });',
          "text(JSON.stringify({ subagentNs, pluginNs, mcpNs, foundNames: found.map((t) => t.name), resolved }));",
        ].join("\n"),
      }),
      { stopReason: "toolUse" },
    ),
    (request) => {
      const result = request.messages.findLast((m) => m.role === "toolResult");
      if (result?.role === "toolResult") {
        scriptOutput = result.content
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("\n");
      }
      return fauxAssistantMessage("Inspected");
    },
  ]);

  await f.run("Inspect namespaces");
  expect(scriptOutput).toContain("Script completed");
  const payloadText = scriptOutput.split("\nOutput:\n")[1] ?? "";
  const parsed = JSON.parse(payloadText) as {
    subagentNs: { name: string; tools: string[] };
    pluginNs: { name: string; tools: string[] };
    mcpNs: { name: string; tools: string[] };
    foundNames: string[];
    resolved: string;
  };
  expect(parsed.subagentNs.name).toBe("subagent");
  expect(parsed.subagentNs.tools).toContain("subagent");
  expect(parsed.pluginNs.name).toBe("mol-docking");
  expect(parsed.pluginNs.tools).toEqual(["mol_resolve_structures", "mol_run_docking"]);
  expect(parsed.mcpNs.name).toBe("github");
  expect(parsed.mcpNs.tools).toEqual(["mcp__github__list_issues"]);
  expect(parsed.foundNames).toContain("mol_run_docking");
  expect(parsed.resolved).toBe("resolved:EGFR");
}, 30_000);
