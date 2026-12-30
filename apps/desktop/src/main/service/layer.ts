import type { ImageProcessor } from "@eta/core/images/types";
import { Effect, Layer } from "effect";
import { coreFoundation, coreDomainServices } from "@eta/core/layer";
import { RuntimeSettingsService } from "@eta/core/service/settings/index";
import { runtimeSettings } from "@eta/core/shared/runtime-settings";
import { CredentialService } from "@eta/core/service/credentials/index";
import { CustomProviderService } from "@eta/core/service/models/custom-store";
import { ModelCatalogService } from "./models/index.ts";
import { DesktopSettingsService } from "./settings/index.ts";
import { SkillsService } from "./skills/index.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CoreEnvironment } from "@eta/core/service/environment";
import { ExternalHarnessRegistry } from "@eta/harness";
import { SshExecutionEnv } from "@eta/ssh";

/** Desktop supplies its environment and preferences to the shared runtime graph. */
export function desktopServices(
  dataRoot: string,
  modelLayer = ModelCatalogService.layer,
  processImage?: ImageProcessor,
  skillLayer = SkillsService.layer,
  computer?: CoreEnvironment["computer"],
  compute?: CoreEnvironment["compute"],
  harnesses: ExternalHarnessRegistry = new ExternalHarnessRegistry({ dataRoot }),
  plugins?: CoreEnvironment["plugins"],
  browser?: CoreEnvironment["browser"],
) {
  const worker =
    typeof __dirname === "string"
      ? join(__dirname.replace(/app\.asar(?=[/\\])/, "app.asar.unpacked"), "sandbox-worker.cjs")
      : undefined;
  const foundation = Layer.mergeAll(CredentialService.layer, CustomProviderService.layer).pipe(
    Layer.provideMerge(
      coreFoundation(dataRoot, processImage, {
        userAgent: "eta-desktop",
        computer,
        compute,
        browser,
        questions: true,
        plugins,
        harnesses,
        sshExecutionEnvironment: (binding, cwd) =>
          new SshExecutionEnv({
            binding,
            ...(cwd ? { cwd } : {}),
          }),
        shutdown: "abortForeground",
        sandboxWorkerPath: worker && existsSync(worker) ? worker : undefined,
        codemodeAssets:
          worker && existsSync(worker)
            ? {
                worker: join(worker, "..", "codemode-worker.cjs"),
                wasm: join(worker, "..", "quickjs.wasm"),
              }
            : undefined,
      }),
    ),
  );
  const models = modelLayer.pipe(Layer.provideMerge(foundation));
  const settings = DesktopSettingsService.layer.pipe(Layer.provideMerge(models));
  const preferences = Layer.effect(
    RuntimeSettingsService,
    Effect.map(DesktopSettingsService, (settings) => ({
      read: settings.read.pipe(Effect.map(runtimeSettings)),
      subscribe: (listener: () => void) => settings.subscribe(listener),
    })),
  ).pipe(Layer.provideMerge(settings));
  return coreDomainServices(skillLayer).pipe(Layer.provideMerge(preferences));
}
