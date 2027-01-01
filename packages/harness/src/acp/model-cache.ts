import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExternalHarnessId, HarnessCommand, HarnessModelSpec } from "../types.ts";
import type { AcpCache } from "./adapter.ts";
import { parseCommands } from "./commands.ts";
import { modelSpec, thinkingLevels } from "./options.ts";
import { objects, record, string } from "./peer.ts";

/** What each agent last listed, in one file. Losing it only costs another listing. */
function createAgentCache<T>(path: string, parse: (items: unknown) => T[]) {
  let writes: Promise<void> = Promise.resolve();

  async function load(): Promise<Map<string, T[]>> {
    try {
      const saved = record(record(JSON.parse(await readFile(path, "utf8")))?.agents) ?? {};
      return new Map(Object.entries(saved).map(([id, items]) => [id, parse(items)]));
    } catch {
      return new Map();
    }
  }

  return {
    async read(id: ExternalHarnessId): Promise<T[]> {
      await writes;
      return (await load()).get(id) ?? [];
    },
    write(id: ExternalHarnessId, items: readonly T[]): Promise<void> {
      const next = writes.then(async () => {
        const agents = await load();
        agents.set(id, [...items]);
        await mkdir(dirname(path), { recursive: true });
        const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await writeFile(
            temporary,
            `${JSON.stringify({ agents: Object.fromEntries(agents) })}\n`,
            {
              encoding: "utf8",
              mode: 0o600,
            },
          );
          await rename(temporary, path);
        } catch (error) {
          await unlink(temporary).catch(() => {});
          throw error;
        }
      });
      writes = next.catch(() => {});
      return next;
    },
  };
}

export const createModelCache = (dataRoot: string): AcpCache<HarnessModelSpec> =>
  createAgentCache(join(dataRoot, "harnesses", "models.json"), (items) =>
    objects(items).flatMap((model) => {
      const modelId = string(model.id);
      if (!modelId) return [];
      const levels = Array.isArray(model.thinkingLevels) ? model.thinkingLevels : [];
      const context = model.contextWindow;
      return [
        modelSpec(
          modelId,
          string(model.name) ?? modelId,
          thinkingLevels(levels),
          typeof context === "number" && Number.isSafeInteger(context) && context > 0
            ? context
            : undefined,
        ),
      ];
    }),
  );

export const createCommandCache = (dataRoot: string): AcpCache<HarnessCommand> =>
  createAgentCache(join(dataRoot, "harnesses", "commands.json"), parseCommands);
