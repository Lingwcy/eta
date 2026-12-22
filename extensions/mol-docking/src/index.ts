import registerMolDocking, {
  checkHealth,
  EXTENSION_ROOT,
  findPixiBinary,
  isRuntimeInstalled,
} from "./plugin.mjs";
import { runPixiBootstrap } from "./worker-client.ts";

interface PiCommandContext {
  readonly ui: {
    notify(message: string, level: "info" | "warning" | "error"): void;
  };
}

interface PiExtensionApi {
  readonly runtimeDir?: string;
  readonly pixiBin?: string;
  registerTool(tool: Record<string, unknown>): void;
  registerCommand(
    name: string,
    spec: {
      readonly description: string;
      readonly handler: (args: unknown, ctx: PiCommandContext) => Promise<void> | void;
    },
  ): void;
}

export default function molDockingExtension(pi: PiExtensionApi) {
  registerMolDocking(pi);

  pi.registerCommand("mol-status", {
    description: "Check native Pixi molecular docking runtime status and installed bio packages",
    handler: async (_args, ctx) => {
      const pixiBin = findPixiBinary();
      if (!isRuntimeInstalled()) {
        ctx.ui.notify(
          `mol-docking runtime not installed yet (pixi: ${pixiBin ?? "missing"}). Run /mol-setup to install.`,
          "warning",
        );
        return;
      }
      try {
        const health = (await checkHealth()) as Record<string, unknown>;
        ctx.ui.notify(`mol-docking ready: ${JSON.stringify(health.versions)}`, "info");
      } catch (err) {
        ctx.ui.notify(`mol-docking health check failed: ${(err as Error).message}`, "error");
      }
    },
  });

  pi.registerCommand("mol-setup", {
    description:
      "Install the isolated Pixi molecular docking runtime (~2.5 GB, zero impact on Eta)",
    handler: async (_args, ctx) => {
      ctx.ui.notify(`Installing Pixi molecular runtime in ${EXTENSION_ROOT}...`, "info");
      try {
        await runPixiBootstrap();
        const health = (await checkHealth()) as Record<string, unknown>;
        ctx.ui.notify(`mol-docking runtime ready: ${JSON.stringify(health.versions)}`, "info");
      } catch (err) {
        ctx.ui.notify(`Setup failed: ${(err as Error).message}`, "error");
      }
    },
  });
}
